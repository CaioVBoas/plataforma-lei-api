import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../database/prisma.module';
import { PrismaService } from '../../database/prisma.service';
import { NoticesModule } from '../notices/notices.module';
import { MailModule } from '../notifications/mail.module';
import { TriageModule } from '../triage/triage.module';
import { TriageService } from '../triage/triage.service';
import { CourseCatalogService } from './courseCatalog.service';

describe('CourseCatalogService', () => {
  it('lê as cadeiras em ordem estável e chega à triagem', async () => {
    const findMany = jest.fn().mockResolvedValue([{ key: 'banco-de-dados' }]);
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        PrismaModule,
        MailModule,
        NoticesModule,
        TriageModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({ catalogCourse: { findMany } })
      .compile();

    expect(module.get(TriageService)).toBeInstanceOf(TriageService);
    await expect(
      module.get(CourseCatalogService, { strict: false }).list(),
    ).resolves.toMatchObject([{ key: 'banco-de-dados' }]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { key: 'asc' } }),
    );
  });
});
