import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ParteProjeto, Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { withActiveAccount } from '../../common/utils/activeAccount';
import { DELETED_FOCAL_NAME } from '../../common/utils/deletedAccount';
import { parseUserId } from '../../common/utils/parseUserId';
import { checkPasswordRules, SALT_ROUNDS } from '../../common/utils/password';
import { toStoredImage } from '../../common/validation/imageDataUrl';
import { PrismaService } from '../../database/prisma.service';
import { MatchQueue } from '../matchmaking/matchQueue.service';
import { SeatTracker } from '../matchmaking/seatTracker.service';
import { Notices } from '../notices/notices.service';
import { AuthService } from '../auth/auth.service';
import {
  ChangePasswordDto,
  DeleteAccountDto,
} from '../auth/dto/accessAccount.dto';
import { lockOrganizations } from '../projects/projects.locks';
import { COUNTING_PROJECT } from '../projects/projects.rules';
import {
  endProjectsOnLeave,
  hideDemandsOfDeletedPartners,
} from '../projects/projects.workflow';
import { eraseTriageOfPartner } from '../triage/triageErasure';
import { OrgAccountDto } from './dto/orgAccount.dto';
import { OrgProfileDto } from './dto/orgProfile.dto';
import { SetClassLimitDto } from './dto/setClassLimit.dto';
import { UpdateOrgAccountDto } from './dto/updateOrgAccount.dto';
import { UpdateOrgImagesDto } from './dto/updateOrgImages.dto';
import { UpdateOrgProfileDto } from './dto/updateOrgProfile.dto';

// `select` explícito: campo novo no schema não aparece sozinho na resposta.
const ORG_SELECT = {
  id: true,
  name: true,
  type: true,
  location: true,
  about: true,
  audience: true,
  site: true,
  meetingCadence: true,
  onSiteVisit: true,
  logo: true,
  cover: true,
  focalName: true,
  focalRole: true,
  contactEmail: true,
  phone: true,
  channel: true,
  tutorialSeen: true,
  classLimit: true,
  user: { select: { email: true } },
} satisfies Prisma.PartnerSelect;

type OrgRecord = Prisma.PartnerGetPayload<{ select: typeof ORG_SELECT }>;

/** Canal padrão do schema, usado quando o registro antigo veio sem nenhum. */
const DEFAULT_CHANNEL = 'E-mail';

const PARTNER_NOT_FOUND = 'Perfil de organização não encontrado.';

@Injectable()
export class OrgProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notices: Notices,
    private readonly seats: SeatTracker,
    private readonly matchQueue: MatchQueue,
    private readonly authService: AuthService,
  ) {}

  async getAccount(userId: string): Promise<OrgAccountDto> {
    return toAccountDto(await this.getPartner(userId));
  }

  async updateAccount(
    userId: string,
    dto: UpdateOrgAccountDto,
  ): Promise<OrgAccountDto> {
    // A conta é o ponto focal: nome e cargo são as mesmas colunas do contato.
    const updated = await this.update(userId, {
      focalName: dto.name?.trim(),
      focalRole: dto.position?.trim(),
      phone: dto.phone?.trim(),
      tutorialSeen: dto.tutorialSeen,
    });

    return toAccountDto(updated);
  }

  async setClassLimit(userId: string, dto: SetClassLimitDto): Promise<void> {
    const partner = await this.getPartner(userId);

    await withActiveAccount(this.prisma, parseUserId(userId), async (tx) => {
      await lockOrganizations(tx, [partner.id]);
      // Sem limite valia uma turma por demanda; definir um pode abrir lugares.
      const announce = await this.seats.track(tx, { id: partner.id });
      // A condição vai na própria gravação: num clique duplo, só uma passa.
      const { count } = await tx.partner.updateMany({
        where: { id: partner.id, classLimit: null },
        data: { classLimit: dto.classLimit },
      });
      if (count === 0) {
        throw new BusinessRuleException('O limite de turmas já foi definido.');
      }
      await announce(`limit-${partner.id}`);
    });
  }

  async getProfile(userId: string): Promise<OrgProfileDto> {
    return toProfileDto(await this.getPartner(userId));
  }

  async updateProfile(
    userId: string,
    dto: UpdateOrgProfileDto,
  ): Promise<OrgProfileDto> {
    const partner = await this.getPartner(userId);
    const { contact } = dto;

    const updated = await this.update(userId, {
      type: dto.type,
      location: dto.location?.trim(),
      about: dto.about?.trim(),
      audience: dto.audience?.trim(),
      site: dto.site?.trim(),
      meetingCadence: dto.meetingCadence?.trim(),
      onSiteVisit: dto.onSiteVisit?.trim(),
      ...(contact && {
        focalName: contact.focalName.trim(),
        focalRole: contact.focalRole?.trim(),
        channel: contact.channel?.trim(),
        contactEmail: toStoredContactEmail(contact.email, partner.user?.email),
      }),
    });

    return toProfileDto(updated);
  }

  async updateImages(
    userId: string,
    dto: UpdateOrgImagesDto,
  ): Promise<OrgProfileDto> {
    const updated = await this.update(userId, {
      logo: dto.logo === undefined ? undefined : toStoredImage(dto.logo),
      cover: dto.cover === undefined ? undefined : toStoredImage(dto.cover),
    });

    return toProfileDto(updated);
  }

  async changePassword(userId: string, dto: ChangePasswordDto): Promise<void> {
    const id = parseUserId(userId);
    await this.getPartner(userId);
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, passwordHash: true },
    });
    if (!user) {
      throw new NotFoundException(PARTNER_NOT_FOUND);
    }

    const matches = await bcrypt.compare(dto.current, user.passwordHash);
    if (!matches) {
      throw new BadRequestException('A senha atual não confere.');
    }

    checkPasswordRules(dto.next);
    if (dto.next !== dto.confirm) {
      throw new BadRequestException('As duas senhas novas não são iguais.');
    }
    if (dto.next === dto.current) {
      throw new BadRequestException(
        'A senha nova precisa ser diferente da atual.',
      );
    }

    const passwordHash = await bcrypt.hash(dto.next, SALT_ROUNDS);
    await withActiveAccount(this.prisma, user.id, (tx) =>
      tx.user.update({ where: { id: user.id }, data: { passwordHash } }),
    );
  }

  async deleteAccount(userId: string, dto: DeleteAccountDto): Promise<void> {
    const id = parseUserId(userId);
    const partner = await this.getPartner(userId);
    const email = partner.user?.email ?? '';

    if (dto.typedEmail.trim().toLowerCase() !== email.toLowerCase()) {
      throw new BadRequestException(
        'Digite o e-mail da conta exatamente como aparece acima.',
      );
    }

    await withActiveAccount(this.prisma, id, async (tx) => {
      await lockOrganizations(tx, [partner.id]);
      const announce = await this.seats.track(tx, { id: partner.id });
      const ownProjects = { demand: { partnerId: partner.id } };
      await tx.project.updateMany({
        where: { ...ownProjects, endedBy: ParteProjeto.ORGANIZACAO },
        data: { endReason: null },
      });
      await tx.panelRequest.deleteMany({
        where: { project: ownProjects },
      });
      // Ninguém mais responderia. Turma já aceita segue com o docente.
      const ended = await endProjectsOnLeave(
        tx,
        ownProjects,
        ParteProjeto.ORGANIZACAO,
      );
      for (const projectId of ended) {
        await this.notices.project(tx, projectId, 'organization_left');
      }
      const carriedOn = await tx.project.findMany({
        where: { ...ownProjects, ...COUNTING_PROJECT },
        select: { id: true },
      });
      for (const { id: projectId } of carriedOn) {
        await this.notices.project(tx, projectId, 'organization_left_project');
      }
      await tx.demandQuestion.updateMany({
        where: {
          demand: { partnerId: partner.id },
          answeredBy: { not: partner.name },
        },
        data: { answeredBy: `${DELETED_FOCAL_NAME}, ${partner.name}` },
      });
      if (partner.focalName) {
        await tx.demandInvitation.updateMany({
          where: {
            demand: { partnerId: partner.id },
            fromName: {
              in: [partner.focalName, `${partner.focalName}, ${partner.name}`],
            },
          },
          data: { fromName: DELETED_FOCAL_NAME },
        });
      }
      await tx.demandWatcher.deleteMany({
        where: { demand: { partnerId: partner.id } },
      });
      // Logo e capa saem junto: podem ser fotos com pessoas identificáveis.
      await tx.partner.update({
        where: { id: partner.id },
        data: {
          userId: null,
          accountDeletedAt: new Date(),
          focalName: DELETED_FOCAL_NAME,
          focalRole: null,
          phone: null,
          contactEmail: null,
          channel: null,
          logo: null,
          cover: null,
        },
      });
      await hideDemandsOfDeletedPartners(tx, { partnerId: partner.id });
      await eraseTriageOfPartner(tx, partner.id);
      await this.matchQueue.erasePartner(tx, partner.id);
      await announce(`account-${partner.id}`);
      await tx.user.delete({ where: { id } });
      await this.authService.discardCodes(tx, email);
    });
  }

  private async getPartner(userId: string): Promise<OrgRecord> {
    const partner = await this.prisma.partner.findUnique({
      where: { userId: parseUserId(userId) },
      select: ORG_SELECT,
    });

    if (!partner) {
      throw new NotFoundException(PARTNER_NOT_FOUND);
    }

    return partner;
  }

  private update(
    userId: string,
    data: Prisma.PartnerUpdateManyMutationInput,
  ): Promise<OrgRecord> {
    const id = parseUserId(userId);

    return withActiveAccount(this.prisma, id, async (tx) => {
      const { count } = await tx.partner.updateMany({
        where: { userId: id },
        data,
      });
      if (count === 0) {
        throw new NotFoundException(PARTNER_NOT_FOUND);
      }
      return tx.partner.findUniqueOrThrow({
        where: { userId: id },
        select: ORG_SELECT,
      });
    });
  }
}

/**
 * O e-mail do ponto focal só é gravado quando difere do e-mail de login:
 * assim, enquanto forem iguais, trocar o login também atualiza o contato.
 */
function toStoredContactEmail(
  email: string,
  loginEmail: string | undefined,
): string | null {
  const normalized = email.trim().toLowerCase();
  return normalized === loginEmail?.toLowerCase() ? null : normalized;
}

function toAccountDto(partner: OrgRecord): OrgAccountDto {
  return {
    organizationId: String(partner.id),
    name: partner.focalName ?? '',
    email: partner.user?.email ?? '',
    position: partner.focalRole ?? '',
    phone: partner.phone ?? '',
    tutorialSeen: partner.tutorialSeen,
    classLimitDefined: partner.classLimit !== null,
  };
}

function toProfileDto(partner: OrgRecord): OrgProfileDto {
  const organization: OrgProfileDto['organization'] = {
    id: String(partner.id),
    name: partner.name,
    type: partner.type,
    location: partner.location ?? '',
    about: partner.about ?? '',
    audience: partner.audience ?? '',
    site: partner.site ?? '',
    meetingCadence: partner.meetingCadence ?? '',
    onSiteVisit: partner.onSiteVisit ?? '',
    history: [],
  };

  // Sem imagem, o front desenha o monograma: o campo some em vez de vir vazio.
  if (partner.logo) organization.logo = partner.logo;
  if (partner.cover) organization.cover = partner.cover;

  return {
    organization,
    contact: {
      focalName: partner.focalName ?? '',
      focalRole: partner.focalRole ?? '',
      email: partner.contactEmail ?? partner.user?.email ?? '',
      channel: partner.channel ?? DEFAULT_CHANNEL,
    },
  };
}
