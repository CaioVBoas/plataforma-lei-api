import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import {
  CatalogCourse,
  CatalogProgram,
  ContentVariant,
  SyllabusVariant,
} from './courseCatalog.import';
import { CatalogOption, toCatalogOption } from './courseCatalog.options';

@Injectable()
export class CourseCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<CatalogCourse[]> {
    const rows = await this.prisma.catalogCourse.findMany({
      select: {
        key: true,
        name: true,
        workloadHours: true,
        syllabus: true,
        syllabusVariants: true,
        content: true,
        contentVariants: true,
        programs: true,
      },
      orderBy: { key: 'asc' },
    });
    // As colunas Json só são escritas por importCourseCatalog, com estes tipos
    return rows.map((row) => ({
      ...row,
      syllabusVariants: row.syllabusVariants as SyllabusVariant[] | null,
      contentVariants: row.contentVariants as ContentVariant[] | null,
      programs: row.programs as unknown as CatalogProgram[],
    }));
  }

  async options(): Promise<CatalogOption[]> {
    const rows = await this.prisma.catalogCourse.findMany({
      select: { key: true, code: true, name: true, programs: true },
      orderBy: [{ name: 'asc' }, { key: 'asc' }],
    });
    return rows.map(toCatalogOption);
  }
}
