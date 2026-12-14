import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { Student } from 'src/student/entities/student.entity';
import { Subject } from 'src/subject/entities/subject.entity';
import { BasicGrade } from 'src/basic_grade/entities/basic_grade.entity';
import { BehaviorGrade } from 'src/behavior_grade/entities/behavior_grade.entity';
import { UserSubject } from 'src/user/entities/usersubject.entity';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_GRADE = 5; // baholar 1–5 shkalada
const COMMENTS_LIMIT = 3;

// Docx'dagi "01 | BAHOLASH MEZONLARI"
const SCALE = [
  { from: 1, to: 55, mark: 2, status: "Qo'shimcha yordam zarur" },
  { from: 56, to: 70, mark: 3, status: 'Qoniqarli' },
  { from: 71, to: 85, mark: 4, status: 'Yaxshi' },
  { from: 86, to: 100, mark: 5, status: "A'lo" },
];

type Period = { start: string | null; end: string | null };

const round1 = (value: number): number => Math.round(value * 10) / 10;
const toPercent = (avgGrade: number): number => round1((avgGrade / MAX_GRADE) * 100);
const mean = (values: number[]): number | null =>
  values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
const fullName = (u?: { first_name: string; last_name: string } | null): string | null =>
  u ? `${u.first_name} ${u.last_name}` : null;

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
function previousPeriod(start: string, end: string): Period {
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
  constructor(
    @InjectRepository(Student)
    private readonly studentRepository: Repository<Student>,
    @InjectRepository(Subject)
    private readonly subjectRepository: Repository<Subject>,
    @InjectRepository(BasicGrade)
    private readonly basicGradeRepository: Repository<BasicGrade>,
    @InjectRepository(BehaviorGrade)
    private readonly behaviorGradeRepository: Repository<BehaviorGrade>,
    @InjectRepository(UserSubject)
    private readonly userSubjectRepository: Repository<UserSubject>,
  ) { }

  // O'quvchi rivojlanish hisoboti (ZAMON_MAKTABI docx andozasi) uchun barcha ma'lumotlar
  async studentReport(studentId: number, start?: string, end?: string) {
    const period = this.validatePeriod(start, end);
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

    const [subjects, grades, prevAverages, behaviorGrades, classTeachers] = await Promise.all([
      this.subjectRepository.find({ select: { id: true, name: true }, order: { id: 'ASC' } }),
      this.loadGrades(studentId, period),
      prev ? this.loadSubjectAverages(studentId, prev) : Promise.resolve(new Map<number, number>()),
      this.loadBehavior(studentId, period),
      classId ? this.loadClassTeachers(classId) : Promise.resolve(new Map<number, Set<string>>()),
    ]);

    // ---------- Fanlar ----------
    const bySubject = new Map<number, BasicGrade[]>();
    for (const g of grades) {
      if (!g.subject) continue;
      const list = bySubject.get(g.subject.id) ?? [];
      list.push(g);
      bySubject.set(g.subject.id, list);
    }

    const subjectRows = subjects.map((subject) => {
      const list = bySubject.get(subject.id) ?? [];
      const avg = mean(list.map((g) => Number(g.grade)));
      const percent = avg === null ? null : toPercent(avg);
      const scale = scaleOf(percent);
      const prevAvg = prevAverages.get(subject.id);
      const prevPercent = prevAvg === undefined ? null : toPercent(prevAvg);

      const teachers = new Set(classTeachers.get(subject.id) ?? []);
      for (const g of list) {
        const name = fullName(g.user);
        if (name) teachers.add(name);
      }

      return {
        subject_id: subject.id,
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
    const prevOverallAvg = mean(Array.from(prevAverages.values()).map(toPercent));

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
        grades_count: grades.length,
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

  // subject_id -> shu sinfga shu fandan dars beradigan ustozlar
  private async loadClassTeachers(classId: number) {
    const rows = await this.userSubjectRepository
      .createQueryBuilder('us')
      .innerJoin('us.classes', 'c')
      .innerJoin('us.user', 'u')
      .innerJoin('us.subject', 'sub')
      .select('sub.id', 'subject_id')
      .addSelect('u.first_name', 'first_name')
      .addSelect('u.last_name', 'last_name')
      .where('c.id = :classId', { classId })
      .getRawMany();

    const map = new Map<number, Set<string>>();
    for (const r of rows) {
      const id = Number(r.subject_id);
      const set = map.get(id) ?? new Set<string>();
      set.add(`${r.first_name} ${r.last_name}`);
      map.set(id, set);
    }
    return map;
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
}
