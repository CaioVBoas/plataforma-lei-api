import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PapelUsuario, Prisma, SituacaoCadastro } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { Role } from '../../common/enums/role.enum';
import { toPapelUsuario, toRole } from '../../common/mappers/role.mapper';
import { toSignupStatus } from '../../common/mappers/signupStatus.mapper';
import { parseUserId } from '../../common/utils/parseUserId';
import { checkPasswordRules, SALT_ROUNDS } from '../../common/utils/password';
import { PrismaService } from '../../database/prisma.service';
import { catalogIdsOf } from '../courseCatalog/courseCatalog.options';
import { EmailSender } from '../notifications/emailSender';
import { renderVerificationCode } from '../notifications/templates/verificationCode';
import { assertCurrentTerms, TERMS_VERSION } from '../terms/terms';
import { AuthResponseDto, UserResponseDto } from './dto/authResponse.dto';
import { CodeSentDto } from './dto/codeSent.dto';
import { LoginDto } from './dto/login.dto';
import {
  AccessRoleParam,
  RequestPasswordResetDto,
  ResetPasswordDto,
} from './dto/passwordReset.dto';
import { RegisterPartnerDto } from './dto/registerPartner.dto';
import {
  RegisterProfessorDto,
  UFPE_EMAIL_PATTERN,
} from './dto/registerProfessor.dto';
import { RegisterStudentDto } from './dto/registerStudent.dto';
import {
  CODE_RESEND_SECONDS,
  CODE_TTL_MS,
  CodePurpose,
  VerificationCodesService,
} from './verificationCodes.service';

export { SALT_ROUNDS };

/**
 * Mensagem única para e-mail inexistente e senha incorreta: revelar qual dos
 * dois falhou permitiria enumerar as contas cadastradas.
 */
const INVALID_CREDENTIALS = 'Credenciais inválidas.';

/** Uma mensagem só: não diz se a conta da organização existe ou foi excluída. */
const PARTNER_NAME_TAKEN =
  'Já existe um cadastro com o nome desta organização. Fale com o L.E.I.';

const normalizePartnerName = (name: string) => name.trim().toLowerCase();

/**
 * Seleção explícita em toda query de usuário. O `passwordHash` só entra onde é
 * indispensável (verificação de credenciais) e nunca sai deste service — o
 * contrato não depende de nenhum filtro de serialização para escondê-lo.
 */
const USER_SELECT = {
  id: true,
  email: true,
  role: true,
  professor: { select: { name: true, signupStatus: true } },
  student: { select: { name: true } },
  partner: { select: { name: true } },
} satisfies Prisma.UserSelect;

type UserWithProfiles = {
  id: number;
  email: string;
  role: PapelUsuario;
  professor: { name: string; signupStatus: SituacaoCadastro } | null;
  student: { name: string } | null;
  partner: { name: string } | null;
};

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly emailSender: EmailSender,
    private readonly config: ConfigService,
    private readonly codes: VerificationCodesService,
  ) {}

  async requestProfessorSignupCode(
    dto: RegisterProfessorDto,
  ): Promise<CodeSentDto> {
    assertCurrentTerms(dto.acceptedTermsVersion);
    checkPasswordRules(dto.password);
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(
        'Este e-mail já tem conta. Entre com ele ou use "Esqueci minha senha".',
      );
    }
    await catalogIdsOf(this.prisma, dto.courseKeys);
    return this.sendCode('cadastro', 'docente', dto.email);
  }

  async requestPartnerSignupCode(
    dto: RegisterPartnerDto,
  ): Promise<CodeSentDto> {
    assertCurrentTerms(dto.acceptedTermsVersion);
    checkPasswordRules(dto.password);
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(
        'Este e-mail já tem conta. Entre com ele ou use "Esqueci minha senha".',
      );
    }
    await this.ensurePartnerNameAvailable(this.prisma, dto.name);
    return this.sendCode('cadastro', 'organizacao', dto.email);
  }

  async registerStudent(dto: RegisterStudentDto): Promise<AuthResponseDto> {
    return this.register(dto, Role.STUDENT, (tx, userId) =>
      tx.student.create({
        data: {
          userId,
          name: dto.name,
          registrationNumber: dto.registrationNumber,
        },
        select: { name: true },
      }),
    );
  }

  async registerProfessor(dto: RegisterProfessorDto): Promise<AuthResponseDto> {
    assertCurrentTerms(dto.acceptedTermsVersion);
    checkPasswordRules(dto.password);
    await this.codes.consume(
      'cadastro',
      'docente',
      dto.email,
      this.requireCode(dto.code),
    );
    return this.register(dto, Role.PROFESSOR, async (tx, userId) => {
      await this.recordTerms(tx, userId);
      const catalogCourseIds = await catalogIdsOf(tx, dto.courseKeys);
      return tx.professor.create({
        data: {
          userId,
          name: dto.name,
          department: dto.department,
          signupStatus: SituacaoCadastro.EM_ANALISE,
          catalogCourses: {
            create: catalogCourseIds.map((catalogCourseId) => ({
              catalogCourseId,
            })),
          },
        },
        select: { name: true, signupStatus: true },
      });
    });
  }

  async registerPartner(dto: RegisterPartnerDto): Promise<AuthResponseDto> {
    assertCurrentTerms(dto.acceptedTermsVersion);
    checkPasswordRules(dto.password);
    await this.codes.consume(
      'cadastro',
      'organizacao',
      dto.email,
      this.requireCode(dto.code),
    );
    return this.register(dto, Role.ORGANIZATION, async (tx, userId) => {
      // Cadastros com o mesmo nome esperam uns aos outros até o commit; sem
      // isso, dois simultâneos passariam pela checagem.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${normalizePartnerName(dto.name)}))`;
      await this.ensurePartnerNameAvailable(tx, dto.name);
      await this.recordTerms(tx, userId);
      return tx.partner.create({
        data: {
          userId,
          name: dto.name.trim(),
          type: dto.type,
          location: dto.location,
          focalName: dto.focalName,
          focalRole: dto.focalRole,
          classLimit: dto.classLimit,
        },
        select: { name: true },
      });
    });
  }

  /** Na transação da conta: não existe conta nova sem o aceite registrado. */
  private async recordTerms(
    tx: Prisma.TransactionClient,
    userId: number,
  ): Promise<void> {
    await tx.termsAcceptance.create({
      data: { userId, version: TERMS_VERSION },
    });
  }

  async requestPasswordReset(
    dto: RequestPasswordResetDto,
  ): Promise<CodeSentDto> {
    const email = dto.email.trim().toLowerCase();
    if (dto.role === 'docente' && !UFPE_EMAIL_PATTERN.test(email)) {
      throw new BadRequestException('Use seu e-mail @ufpe.br ou @cin.ufpe.br.');
    }
    const expectedRole =
      dto.role === 'docente' ? PapelUsuario.DOCENTE : PapelUsuario.PARCEIRO;
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, role: true },
    });
    if (!user || user.role !== expectedRole) {
      throw new BadRequestException(
        'Nenhuma conta encontrada com este e-mail.',
      );
    }
    return this.sendCode('senha', dto.role, dto.email);
  }

  async resetPassword(dto: ResetPasswordDto): Promise<void> {
    checkPasswordRules(dto.password);
    if (dto.password !== dto.confirm) {
      throw new BadRequestException('As duas senhas não são iguais.');
    }
    await this.codes.consume('senha', dto.role, dto.email, dto.code);

    const email = dto.email.trim().toLowerCase();
    const expectedRole =
      dto.role === 'docente' ? PapelUsuario.DOCENTE : PapelUsuario.PARCEIRO;
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, role: true },
    });
    if (!user || user.role !== expectedRole) {
      throw new BadRequestException(
        'Nenhuma conta encontrada com este e-mail.',
      );
    }

    const passwordHash = await bcrypt.hash(dto.password, SALT_ROUNDS);
    // O e-mail no filtro: a conta pode ter sido excluída enquanto isso.
    const { count } = await this.prisma.user.updateMany({
      where: { id: user.id, email },
      data: { passwordHash },
    });
    if (count === 0) {
      throw new BadRequestException(
        'Nenhuma conta encontrada com este e-mail.',
      );
    }
  }

  discardCodes(tx: Prisma.TransactionClient, email: string): Promise<void> {
    return this.codes.discard(tx, email);
  }

  /**
   * A comparação é feita aqui porque o filtro `insensitive` do Prisma vira
   * ILIKE, que trata `%` e `_` do nome digitado como curingas.
   */
  private async ensurePartnerNameAvailable(
    db: Prisma.TransactionClient,
    name: string,
  ): Promise<void> {
    const partners = await db.partner.findMany({ select: { name: true } });
    const wanted = normalizePartnerName(name);
    if (
      partners.some((partner) => normalizePartnerName(partner.name) === wanted)
    ) {
      throw new ConflictException(PARTNER_NAME_TAKEN);
    }
  }

  private async sendCode(
    purpose: CodePurpose,
    role: AccessRoleParam,
    email: string,
  ): Promise<CodeSentDto> {
    const sentTo = email.trim();
    const code = await this.codes.issue(purpose, role, email, (code) =>
      this.emailSender.send({
        to: sentTo,
        ...renderVerificationCode({
          code,
          purpose,
          expiresInMinutes: CODE_TTL_MS / 60_000,
        }),
      }),
    );
    return {
      sentTo,
      ...(this.exposeDemoCode() ? { demoCode: code } : {}),
      resendIn: CODE_RESEND_SECONDS,
    };
  }

  /**
   * Só o desenvolvimento local devolve o código na resposta, e só quando
   * pedido por variável explícita. Em produção nunca: a trava de `APP_ENV`
   * vale mesmo que `EXPOSE_DEMO_CODE` seja deixada ligada por engano.
   * `NODE_ENV` não serve aqui: a imagem Docker o fixa em `production` até no
   * ambiente local.
   */
  private exposeDemoCode(): boolean {
    const requested =
      this.config.get<string>('EXPOSE_DEMO_CODE')?.trim().toLowerCase() ===
      'true';
    return requested && this.config.get<string>('APP_ENV') !== 'production';
  }

  /**
   * O código é obrigatório no cadastro. Aceitá-lo como opcional deixava criar
   * conta com o e-mail de outra pessoa, bastando omitir o campo.
   */
  private requireCode(code: string | undefined): string {
    if (code === undefined || code.trim() === '') {
      throw new BadRequestException(
        'Digite os 6 números do código enviado ao e-mail.',
      );
    }
    return code;
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { ...USER_SELECT, passwordHash: true },
    });

    if (!user) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    const passwordMatches = await bcrypt.compare(
      dto.password,
      user.passwordHash,
    );
    if (!passwordMatches) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    // Desmonta explicitamente: o passwordHash não segue adiante nem por acidente.
    return this.buildAuthResponse({
      id: user.id,
      email: user.email,
      role: user.role,
      professor: user.professor,
      student: user.student,
      partner: user.partner,
    });
  }

  /**
   * Resolve o usuário a partir do `sub` do token — nunca de parâmetro enviado
   * pelo cliente.
   */
  async me(userId: string): Promise<UserResponseDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: parseUserId(userId) },
      select: USER_SELECT,
    });

    if (!user) {
      throw new UnauthorizedException();
    }

    return this.toUserResponse(user);
  }

  private async register(
    dto: { email: string; password: string },
    role: Role,
    createProfile: (
      tx: Prisma.TransactionClient,
      userId: number,
    ) => Promise<{ name: string; signupStatus?: SituacaoCadastro }>,
  ): Promise<AuthResponseDto> {
    const passwordHash = await bcrypt.hash(dto.password, SALT_ROUNDS);

    try {
      // Usuário e perfil nascem juntos ou não nascem: sem a transação, uma
      // falha no segundo passo deixaria um usuário sem perfil no banco.
      const email = dto.email.trim().toLowerCase();
      const user = await this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            email,
            passwordHash,
            role: toPapelUsuario(role),
          },
          select: { id: true, email: true, role: true },
        });

        const profile = await createProfile(tx, created.id);

        return {
          ...created,
          name: profile.name,
          signupStatus: profile.signupStatus,
        };
      });

      return this.buildAuthResponse(user);
    } catch (error) {
      throw this.translateWriteError(error);
    }
  }

  /**
   * A restrição de unicidade do banco é a autoridade final: sob concorrência,
   * a transação aborta e nada fica persistido. Aqui só traduzimos o erro.
   */
  private translateWriteError(error: unknown): unknown {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      const target = this.uniqueTargetOf(error);

      if (target.includes('email')) {
        return new ConflictException('E-mail já cadastrado.');
      }
      if (target.includes('registrationnumber')) {
        return new ConflictException('Matrícula já cadastrada.');
      }
      return new ConflictException('Registro já existente.');
    }

    return error;
  }

  private uniqueTargetOf(error: Prisma.PrismaClientKnownRequestError): string {
    const target = error.meta?.target;
    const asText = Array.isArray(target)
      ? target.join(',')
      : typeof target === 'string'
        ? target
        : error.message;

    return asText.toLowerCase();
  }

  private buildAuthResponse(
    user: Omit<UserWithProfiles, 'professor' | 'student' | 'partner'> & {
      name?: string;
      signupStatus?: SituacaoCadastro;
      professor?: UserWithProfiles['professor'];
      student?: { name: string } | null;
      partner?: { name: string } | null;
    },
  ): AuthResponseDto {
    const userResponse = this.toUserResponse(user);

    // O payload precisa ser exatamente { sub, email, role }: é o que a
    // JwtStrategy já existente consome. Qualquer outro formato quebraria o
    // JwtAuthGuard silenciosamente.
    const accessToken = this.jwtService.sign({
      sub: userResponse.id,
      email: userResponse.email,
      role: userResponse.role,
    });

    return { user: userResponse, accessToken };
  }

  private toUserResponse(user: {
    id: number;
    email: string;
    role: PapelUsuario;
    name?: string;
    signupStatus?: SituacaoCadastro;
    professor?: UserWithProfiles['professor'];
    student?: { name: string } | null;
    partner?: { name: string } | null;
  }): UserResponseDto {
    // O nome vem do perfil, nunca de User. Sem perfil, o campo é omitido.
    const name =
      user.name ??
      user.professor?.name ??
      user.student?.name ??
      user.partner?.name;

    const response: UserResponseDto = {
      id: String(user.id),
      email: user.email,
      role: toRole(user.role),
    };

    if (name !== undefined) {
      response.name = name;
    }

    const situacao = user.signupStatus ?? user.professor?.signupStatus;
    if (user.role === PapelUsuario.DOCENTE && situacao) {
      response.signupStatus = toSignupStatus(situacao);
    }

    return response;
  }
}
