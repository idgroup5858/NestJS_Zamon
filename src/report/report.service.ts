import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { Student } from 'src/student/entities/student.entity';
import { BasicGrade } from 'src/basic_grade/entities/basic_grade.entity';
import { BehaviorGrade } from 'src/behavior_grade/entities/behavior_grade.entity';
import { UserSubject } from 'src/user/entities/usersubject.entity';
import { StudentReport } from './entities/student_report.entity';
import { UpdateStudentReportDto } from './dto/update-student_report.dto';
import { BEHAVIOR_DIRECTIONS, GOAL_AREAS, ReportAiService } from './report_ai.service';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_GRADE = 5; // baholar 1–5 shkalada
const COMMENTS_LIMIT = 3;
const AI_RETRY_AFTER_MS = 10 * 60 * 1000; // AI xato bersa, GET 10 daqiqa davomida qayta urinmaydi (limit tejaladi)

// Docx'dagi "01 | BAHOLASH MEZONLARI"
const SCALE = [
  { from: 1, to: 55, mark: 2, status: "Qo'shimcha yordam zarur" },
  { from: 56, to: 70, mark: 3, status: 'Qoniqarli' },
  { from: 71, to: 85, mark: 4, status: 'Yaxshi' },
  { from: 86, to: 100, mark: 5, status: "A'lo" },
];

// Ustoz PATCH orqali o'zgartira oladigan maydonlar (boshqa maydonlar e'tiborga olinmaydi)
const EDITABLE_FIELDS = [
  'quarter', 'monthly_theme', 'attended_days', 'absent_excused', 'absent_unexcused', 'late_count',
  'club_activity', 'student_opinion', 'parent_opinion', 'overall_comment', 'subject_notes', 'behavior_notes',
  'academic_strengths', 'practical_skills', 'behavior_achievements', 'development_needs', 'goals',
  'mentor_conclusion', 'parent_recommendation', 'school_family_agreement',
] as const;

type Period = { start: string | null; end: string | null };
type FullPeriod = { start: string; end: string };

const round1 = (value: number): number => Math.round(value * 10) / 10;
const toPercent = (avgGrade: number): number => round1((avgGrade / MAX_GRADE) * 100);
const mean = (values: number[]): number | null =>
  values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
const fullName = (u?: { first_name: string; last_name: string } | null): string | null =>
  u ? `${u.first_name} ${u.last_name}` : null;
const same = (a: string | null | undefined, b: string) => (a ?? '').trim().toLowerCase() === b.toLowerCase();

function scaleOf(percent: number | null) {
  if (percent === null) return null;
  const p = Math.round(percent);
  return SCALE.find((s) => p <= s.to) ?? SCALE[SCALE.length - 1];
}

function formatDate(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

// "2026-12-14" -> "2026–2027" (o'quv yili sentabrdan boshlanadi)
function academicYear(date: string): string {
  const [year, month] = date.split('-').map(Number);
  const startYear = month >= 9 ? year : year - 1;
  return `${startYear}–${startYear + 1}`;
}

// Tanlangan davrdan oldingi, xuddi shunday uzunlikdagi davr ("Chorakdagi o'sish" uchun)
function previousPeriod(start: string, end: string): FullPeriod {
  const day = 24 * 60 * 60 * 1000;
  const s = Date.parse(`${start}T00:00:00Z`);
  const e = Date.parse(`${end}T00:00:00Z`);
  const prevEnd = s - day;
  const prevStart = prevEnd - (e - s);
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { start: iso(prevStart), end: iso(prevEnd) };
}

@Injectable()
export class ReportService {
  private readonly logger = new Logger(ReportService.name);
  // Bir hisobot uchun AI bir vaqtda ikki marta chaqirilmasin (report id -> jarayon)
  private readonly aiInFlight = new Map<number, Promise<StudentReport>>();
  // report id -> oxirgi AI xatosi vaqti
  private readonly aiFailedAt = new Map<number, number>();

  constructor(
    @InjectRepository(Student)
    private readonly studentRepository: Repository<Student>,
    @InjectRepository(BasicGrade)
    private readonly basicGradeRepository: Repository<BasicGrade>,
    @InjectRepository(BehaviorGrade)
    private readonly behaviorGradeRepository: Repository<BehaviorGrade>,
    @InjectRepository(UserSubject)
    private readonly userSubjectRepository: Repository<UserSubject>,
    @InjectRepository(StudentReport)
    private readonly reportRepository: Repository<StudentReport>,
    private readonly reportAiService: ReportAiService,
  ) { }

  // ===================== ENDPOINTLAR =====================

  // Hisobot: baholar har safar hisoblanadi. Shu davr uchun xulosa hali yo'q bo'lsa AI yozib saqlaydi.
  async studentReport(studentId: number, start?: string, end?: string) {
    const period = this.validatePeriod(start, end);
    const data = await this.buildData(studentId, period);
    if (!period.start || !period.end) {
      return this.compose(data, null, "AI xulosa uchun start va end yuboring");
    }
    const fullPeriod = { start: period.start, end: period.end };

    let row = await this.findOrCreateRow(studentId, fullPeriod);
    let aiError: string | null = null;
    // AI har bir hisobot uchun bir marta, bitta so'rov bilan yoziladi.
    // Ustoz qo'lda tahrirlagan bo'lsa AI o'zi qayta yozmaydi.
    if (!row.ai_generated_at && !row.edited_at) {
      const failedAt = this.aiFailedAt.get(row.id);
      if (failedAt && Date.now() - failedAt < AI_RETRY_AFTER_MS) {
        aiError = "AI oldinroq javob bermadi, birozdan keyin avtomatik qayta urinadi (yoki generate endpointini chaqiring)";
      } else {
        try {
          row = await this.runAi(row, data);
          this.aiFailedAt.delete(row.id);
        } catch (error) {
          this.aiFailedAt.set(row.id, Date.now());
          aiError = error?.message ?? 'AI xatosi';
          this.logger.warn(`Hisobot #${row.id} uchun AI xulosa yozilmadi: ${aiError}`);
        }
      }
    }
    return this.compose(data, row, aiError);
  }

  // AI xulosalarni qayta yozadi (qo'lda kiritilgan davomat, fikrlar va h.k. saqlanib qoladi)
  async regenerate(studentId: number, start?: string, end?: string) {
    const period = this.validatePeriod(start, end);
    if (!period.start || !period.end) throw new BadRequestException('AI xulosa uchun start va end kerak');
    const fullPeriod = { start: period.start, end: period.end };

    const data = await this.buildData(studentId, period);
    const row = await this.runAi(await this.findOrCreateRow(studentId, fullPeriod), data);
    this.aiFailedAt.delete(row.id);
    return this.compose(data, row, null);
  }

  // Ustoz istalgan maydonni tahrirlaydi
  async update(reportId: number, userId: number, dto: UpdateStudentReportDto) {
    const exists = await this.reportRepository.exists({ where: { id: reportId } });
    if (!exists) throw new NotFoundException('Report not found');

    const changes: Record<string, any> = {};
    for (const key of EDITABLE_FIELDS) {
      if (dto[key] !== undefined) changes[key] = dto[key];
    }
    if (!Object.keys(changes).length) throw new BadRequestException("O'zgartirish uchun maydon yuborilmadi");

    await this.reportRepository.update(reportId, {
      ...changes,
      edited_by: { id: userId },
      edited_at: new Date(),
    });
    return this.formatConclusions(await this.findRowById(reportId));
  }

  // ===================== HISOB-KITOB =====================

  private async buildData(studentId: number, period: Period) {
    const prev = period.start && period.end ? previousPeriod(period.start, period.end) : null;

    const student = await this.studentRepository
      .createQueryBuilder('st')
      .leftJoinAndSelect('st.classs', 'c')
      .leftJoin('c.users', 'mentor')
      .addSelect(['mentor.id', 'mentor.first_name', 'mentor.last_name']) // parol olinmaydi
      .where('st.id = :studentId', { studentId })
      .getOne();
    if (!student) throw new NotFoundException('Student not found');

    const classId = student.classs?.id ?? null;

    const [classSubjects, grades, prevAverages, behaviorGrades] = await Promise.all([
      classId ? this.loadClassSubjects(classId) : Promise.resolve([]),
      this.loadGrades(studentId, period),
      prev ? this.loadSubjectAverages(studentId, prev) : Promise.resolve(new Map<number, number>()),
      this.loadBehavior(studentId, period),
    ]);

    // ---------- Fanlar (faqat sinfga biriktirilganlari) ----------
    const bySubject = new Map<number, BasicGrade[]>();
    for (const g of grades) {
      if (!g.subject) continue;
      const list = bySubject.get(g.subject.id) ?? [];
      list.push(g);
      bySubject.set(g.subject.id, list);
    }

    const subjectRows = classSubjects.map((subject) => {
      const list = bySubject.get(subject.subject_id) ?? [];
      const avg = mean(list.map((g) => Number(g.grade)));
      const percent = avg === null ? null : toPercent(avg);
      const scale = scaleOf(percent);
      const prevAvg = prevAverages.get(subject.subject_id);
      const prevPercent = prevAvg === undefined ? null : toPercent(prevAvg);

      const teachers = new Set(subject.teachers);
      for (const g of list) {
        const name = fullName(g.user);
        if (name) teachers.add(name);
      }

      return {
        subject_id: subject.subject_id,
        name: subject.name,
        teachers: Array.from(teachers),
        grades_count: list.length,
        avg_grade: avg === null ? null : Math.round(avg * 100) / 100,
        percent, // null bo'lsa UI'da «—»
        mark: scale?.mark ?? null,
        status: scale?.status ?? null,
        growth: percent !== null && prevPercent !== null ? round1(percent - prevPercent) : null,
        comments: list
          .filter((g) => g.comment && g.comment.trim())
          .slice(0, COMMENTS_LIMIT)
          .map((g) => ({
            date: formatDate(g.date),
            theme: g.theme,
            grade: g.grade,
            comment: g.comment,
            teacher: fullName(g.user),
          })),
        criteria: this.criteriaStats(list),
      };
    });

    // ---------- Umumiy natija ----------
    const graded = subjectRows.filter((s) => s.percent !== null);
    const overallAvg = mean(graded.map((s) => s.percent as number));
    const overallPercent = overallAvg === null ? null : round1(overallAvg);
    const overallScale = scaleOf(overallPercent);
    const prevOverallAvg = mean(
      classSubjects
        .map((s) => prevAverages.get(s.subject_id))
        .filter((avg): avg is number => avg !== undefined)
        .map(toPercent),
    );

    return {
      academic_year: academicYear(period.end ?? formatDate(new Date())),
      period,
      previous_period: prev,
      generated_at: formatDate(new Date()),
      student: {
        id: student.id,
        first_name: student.first_name,
        last_name: student.last_name,
        father_name: student.father_name,
        full_name: [student.last_name, student.first_name, student.father_name].filter(Boolean).join(' '),
        class: student.classs ? { id: student.classs.id, name: student.classs.name } : null,
        mentor: student.classs?.users
          ? { id: student.classs.users.id, full_name: fullName(student.classs.users) }
          : null,
      },
      scale: SCALE,
      subjects: subjectRows,
      overall: {
        percent: overallPercent,
        mark: overallScale?.mark ?? null,
        status: overallScale?.status ?? null,
        growth:
          overallPercent !== null && prevOverallAvg !== null ? round1(overallPercent - prevOverallAvg) : null,
        graded_subjects: graded.length,
        grades_count: subjectRows.reduce((sum, s) => sum + s.grades_count, 0),
      },
      behavior: this.behaviorStats(behaviorGrades),
      strengths: graded
        .filter((s) => s.mark === 5)
        .sort((a, b) => (b.percent as number) - (a.percent as number))
        .map((s) => ({ subject_id: s.subject_id, name: s.name, percent: s.percent })),
      needs_support: graded
        .filter((s) => (s.mark as number) <= 3)
        .sort((a, b) => (a.percent as number) - (b.percent as number))
        .map((s) => ({ subject_id: s.subject_id, name: s.name, percent: s.percent })),
    };
  }

  private validatePeriod(start?: string, end?: string): Period {
    if (!start && !end) return { start: null, end: null };
    if (!start || !end) throw new BadRequestException('start va end birga berilishi kerak');
    if (!DATE_RE.test(start) || !DATE_RE.test(end)) {
      throw new BadRequestException("start va end YYYY-MM-DD formatida bo'lishi kerak");
    }
    if (start > end) throw new BadRequestException("start end'dan katta bo'lmasligi kerak");
    return { start, end };
  }

  private applyPeriod(qb: SelectQueryBuilder<any>, column: string, period: Period) {
    if (period.start) qb.andWhere(`${column} >= :start`, { start: `${period.start} 00:00:00` });
    if (period.end) qb.andWhere(`${column} <= :end`, { end: `${period.end} 23:59:59.999` });
  }

  // Sinfga biriktirilgan fanlar (ustozlari bilan), fan qo'shilgan tartibda
  private async loadClassSubjects(classId: number) {
    const rows = await this.userSubjectRepository
      .createQueryBuilder('us')
      .innerJoin('us.classes', 'c')
      .innerJoin('us.subject', 'sub')
      .leftJoin('us.user', 'u')
      .select('sub.id', 'subject_id')
      .addSelect('sub.name', 'subject_name')
      .addSelect('u.first_name', 'first_name')
      .addSelect('u.last_name', 'last_name')
      .where('c.id = :classId', { classId })
      .orderBy('sub.id', 'ASC')
      .getRawMany();

    const map = new Map<number, { subject_id: number; name: string; teachers: Set<string> }>();
    for (const r of rows) {
      const id = Number(r.subject_id);
      const entry = map.get(id) ?? { subject_id: id, name: r.subject_name, teachers: new Set<string>() };
      if (r.first_name) entry.teachers.add(`${r.first_name} ${r.last_name}`);
      map.set(id, entry);
    }
    return Array.from(map.values());
  }

  // Davrdagi barcha baholar (eng yangisidan), mezonlari bilan
  private loadGrades(studentId: number, period: Period) {
    const qb = this.basicGradeRepository
      .createQueryBuilder('g')
      .innerJoin('g.student', 'st')
      .leftJoinAndSelect('g.subject', 'sub')
      .leftJoin('g.user', 'u')
      .addSelect(['u.id', 'u.first_name', 'u.last_name'])
      .leftJoinAndSelect('g.items', 'i')
      .leftJoinAndSelect('i.criterion', 'cr')
      .where('st.id = :studentId', { studentId });
    this.applyPeriod(qb, 'g.date', period);
    return qb.orderBy('g.date', 'DESC').getMany();
  }

  // subject_id -> o'rtacha baho (oldingi davr bilan solishtirish uchun)
  private async loadSubjectAverages(studentId: number, period: Period) {
    const qb = this.basicGradeRepository
      .createQueryBuilder('g')
      .innerJoin('g.student', 'st')
      .innerJoin('g.subject', 'sub')
      .select('sub.id', 'subject_id')
      .addSelect('AVG(g.grade)', 'avg_grade')
      .where('st.id = :studentId', { studentId });
    this.applyPeriod(qb, 'g.date', period);
    const rows = await qb.groupBy('sub.id').getRawMany();
    return new Map<number, number>(rows.map((r) => [Number(r.subject_id), Number(r.avg_grade)]));
  }

  private loadBehavior(studentId: number, period: Period) {
    const qb = this.behaviorGradeRepository
      .createQueryBuilder('bg')
      .innerJoin('bg.student', 'st')
      .leftJoinAndSelect('bg.subject', 'sub')
      .leftJoin('bg.user', 'u')
      .addSelect(['u.id', 'u.first_name', 'u.last_name'])
      .leftJoinAndSelect('bg.items', 'i')
      .where('st.id = :studentId', { studentId });
    this.applyPeriod(qb, 'bg.date', period);
    return qb.orderBy('bg.date', 'DESC').getMany();
  }

  // Fan ichida mezonlar bo'yicha o'rtacha (kuchlidan zaifga)
  private criteriaStats(grades: BasicGrade[]) {
    const byCriterion = new Map<string, { criterion_id: number | null; name: string; values: number[] }>();
    for (const g of grades) {
      for (const item of g.items ?? []) {
        const key = item.criterion ? String(item.criterion.id) : 'deleted';
        const entry = byCriterion.get(key) ?? {
          criterion_id: item.criterion?.id ?? null,
          name: item.criterion?.name ?? "o'chirilgan mezon",
          values: [],
        };
        entry.values.push(Number(item.grade));
        byCriterion.set(key, entry);
      }
    }

    return Array.from(byCriterion.values())
      .map((c) => {
        const avg = mean(c.values) as number;
        return {
          criterion_id: c.criterion_id,
          name: c.name,
          grades_count: c.values.length,
          avg_grade: Math.round(avg * 100) / 100,
          percent: toPercent(avg),
        };
      })
      .sort((a, b) => b.avg_grade - a.avg_grade);
  }

  // Xulq-atvor: har bir mezon bo'yicha qaysi bahodan nechta, oxirgi baho va izohlar
  private behaviorStats(records: BehaviorGrade[]) {
    const byType = new Map<
      string,
      { counts: Record<string, number>; last_grade: string | null; last_date: string | null; comments: { date: string; grade: string; comment: string }[] }
    >();

    // records eng yangisidan boshlab keladi
    for (const bg of records) {
      const date = formatDate(bg.date);
      for (const item of bg.items ?? []) {
        const entry = byType.get(item.criteria_type) ?? { counts: {}, last_grade: null, last_date: null, comments: [] };
        entry.counts[item.grade] = (entry.counts[item.grade] ?? 0) + 1;
        if (entry.last_grade === null) {
          entry.last_grade = item.grade;
          entry.last_date = date;
        }
        if (item.comment && item.comment.trim() && entry.comments.length < COMMENTS_LIMIT) {
          entry.comments.push({ date, grade: item.grade, comment: item.comment });
        }
        byType.set(item.criteria_type, entry);
      }
    }

    return {
      records_count: records.length,
      criteria: Array.from(byType.entries()).map(([criteria_type, e]) => ({ criteria_type, ...e })),
      overall_comments: records
        .filter((bg) => bg.overall_comment && bg.overall_comment.trim())
        .slice(0, 5)
        .map((bg) => ({
          date: formatDate(bg.date),
          subject: bg.subject?.name ?? null,
          teacher: fullName(bg.user),
          comment: bg.overall_comment,
        })),
    };
  }

  // ===================== XULOSALAR (student_report) =====================

  private rowQuery() {
    return this.reportRepository
      .createQueryBuilder('r')
      .leftJoin('r.edited_by', 'eb')
      .addSelect(['eb.id', 'eb.first_name', 'eb.last_name']);
  }

  private async findRowById(id: number): Promise<StudentReport> {
    const row = await this.rowQuery().where('r.id = :id', { id }).getOne();
    if (!row) throw new NotFoundException('Report not found');
    return row;
  }

  private findRow(studentId: number, period: FullPeriod) {
    return this.rowQuery()
      .innerJoin('r.student', 'st')
      .where('st.id = :studentId', { studentId })
      .andWhere('r.period_start = :start', { start: period.start })
      .andWhere('r.period_end = :end', { end: period.end })
      .getOne();
  }

  private async findOrCreateRow(studentId: number, period: FullPeriod): Promise<StudentReport> {
    const existing = await this.findRow(studentId, period);
    if (existing) return existing;
    try {
      const saved = await this.reportRepository.save(
        this.reportRepository.create({
          student: { id: studentId } as Student,
          period_start: period.start,
          period_end: period.end,
        }),
      );
      return this.findRowById(saved.id);
    } catch (error) {
      // Ikki so'rov bir vaqtda yaratmoqchi bo'lsa - unique index ushlaydi, bor yozuvni olamiz
      const code = error?.code ?? error?.driverError?.code;
      if (code === 'ER_DUP_ENTRY') {
        const row = await this.findRow(studentId, period);
        if (row) return row;
      }
      throw error;
    }
  }

  private runAi(row: StudentReport, data: any): Promise<StudentReport> {
    const pending = this.aiInFlight.get(row.id);
    if (pending) return pending;

    const job = (async () => {
      const conclusions = await this.reportAiService.generate(data);
      await this.reportRepository.update(row.id, {
        ...conclusions,
        ai_generated_at: new Date(),
        ai_model: this.reportAiService.model,
      });
      return this.findRowById(row.id);
    })().finally(() => this.aiInFlight.delete(row.id));

    this.aiInFlight.set(row.id, job);
    return job;
  }

  // Hisobot javobi: hisoblangan ma'lumot + xulosalar. Fan izohlari qulaylik uchun subjects[] ichiga ham qo'yiladi.
  private compose(data: Awaited<ReturnType<ReportService['buildData']>>, row: StudentReport | null, aiError: string | null) {
    return {
      ...data,
      subjects: data.subjects.map((s) => {
        const note = row?.subject_notes?.find((n) => Number(n.subject_id) === s.subject_id);
        return { ...s, note: note?.teacher_note || null, direction: note?.direction || null };
      }),
      conclusions: row ? this.formatConclusions(row) : null,
      ai_error: aiError,
    };
  }

  private formatConclusions(row: StudentReport) {
    const behavior = row.behavior_notes ?? [];
    const standard = BEHAVIOR_DIRECTIONS.map((d) => ({
      ...d,
      status: behavior.find((n) => same(n.direction, d.direction))?.status ?? null,
    }));
    // Ustoz o'zi qo'shgan qo'shimcha yo'nalishlar ham yo'qolmasin
    const extra = behavior
      .filter((n) => !BEHAVIOR_DIRECTIONS.some((d) => same(n.direction, d.direction)))
      .map((n) => ({ direction: n.direction, description: null, status: n.status }));

    return {
      id: row.id,
      period_start: row.period_start,
      period_end: row.period_end,
      // qo'lda
      quarter: row.quarter,
      monthly_theme: row.monthly_theme,
      attended_days: row.attended_days,
      absent_excused: row.absent_excused,
      absent_unexcused: row.absent_unexcused,
      late_count: row.late_count,
      club_activity: row.club_activity,
      student_opinion: row.student_opinion,
      parent_opinion: row.parent_opinion,
      // AI
      overall_comment: row.overall_comment,
      subject_notes: row.subject_notes ?? [],
      behavior_notes: [...standard, ...extra],
      academic_strengths: row.academic_strengths,
      practical_skills: row.practical_skills,
      behavior_achievements: row.behavior_achievements,
      development_needs: row.development_needs,
      goals: row.goals?.length
        ? row.goals
        : GOAL_AREAS.map((area) => ({ area, goal: null, steps: null, deadline: null, success_criteria: null })),
      mentor_conclusion: row.mentor_conclusion,
      parent_recommendation: row.parent_recommendation,
      school_family_agreement: row.school_family_agreement,
      // kim / qachon
      ai_generated_at: row.ai_generated_at,
      ai_model: row.ai_model,
      edited_at: row.edited_at,
      edited_by: row.edited_by ? { id: row.edited_by.id, full_name: fullName(row.edited_by) } : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
