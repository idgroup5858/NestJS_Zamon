import { Student } from "src/student/entities/student.entity";
import { User } from "src/user/entities/user.entity";
import { Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from "typeorm";

// 02 va 05-bo'lim: fan bo'yicha izoh va rivojlanish yo'nalishi
export type SubjectNote = { subject_id: number; teacher_note: string; direction: string };
// 04-bo'lim: tarbiya yo'nalishi bo'yicha holat
export type BehaviorNote = { direction: string; status: string };
// 07-bo'lim: keyingi chorak maqsadlari
export type ReportGoal = { area: string; goal: string; steps: string; deadline: string; success_criteria: string };

// O'quvchi rivojlanish hisobotining xulosalari (bitta o'quvchi + bitta davr = bitta yozuv).
// Xulosalarni AI yozadi, ustoz keyin tahrirlay oladi. Baholar va foizlar bu yerda saqlanmaydi, har safar hisoblanadi.
@Entity()
@Unique("UQ_student_report_period", ["student", "period_start", "period_end"])
export class StudentReport {

    @PrimaryGeneratedColumn()
    id: number;

    // Bir tomonlama bog'lanish
    @ManyToOne(() => Student, { onDelete: "CASCADE" })
    @JoinColumn({ name: "student_id" })
    student: Student;

    @Column({ type: "date" })
    period_start: string;

    @Column({ type: "date" })
    period_end: string;

    // ---------- Qo'lda (tizimda ma'lumoti yo'q, AI to'ldirmaydi) ----------

    @Column({ type: "varchar", length: 50, nullable: true })
    quarter: string | null;

    @Column({ type: "varchar", length: 255, nullable: true })
    monthly_theme: string | null;

    @Column({ type: "int", nullable: true })
    attended_days: number | null;

    @Column({ type: "int", nullable: true })
    absent_excused: number | null;

    @Column({ type: "int", nullable: true })
    absent_unexcused: number | null;

    @Column({ type: "int", nullable: true })
    late_count: number | null;

    @Column({ type: "varchar", length: 500, nullable: true })
    club_activity: string | null;

    // 09-bo'lim: o'quvchi va ota-onaning o'z fikri (AI yozmaydi)
    @Column({ type: "text", nullable: true })
    student_opinion: string | null;

    @Column({ type: "text", nullable: true })
    parent_opinion: string | null;

    // ---------- AI yozadi, ustoz tahrirlay oladi ----------

    // 03: Umumiy natija izohi
    @Column({ type: "text", nullable: true })
    overall_comment: string | null;

    // 02 + 05
    @Column({ type: "simple-json", nullable: true })
    subject_notes: SubjectNote[] | null;

    // 04
    @Column({ type: "simple-json", nullable: true })
    behavior_notes: BehaviorNote[] | null;

    // 06
    @Column({ type: "text", nullable: true })
    academic_strengths: string | null;

    @Column({ type: "text", nullable: true })
    practical_skills: string | null;

    @Column({ type: "text", nullable: true })
    behavior_achievements: string | null;

    @Column({ type: "text", nullable: true })
    development_needs: string | null;

    // 07
    @Column({ type: "simple-json", nullable: true })
    goals: ReportGoal[] | null;

    // 08
    @Column({ type: "text", nullable: true })
    mentor_conclusion: string | null;

    @Column({ type: "text", nullable: true })
    parent_recommendation: string | null;

    @Column({ type: "text", nullable: true })
    school_family_agreement: string | null;

    // ---------- Kim / qachon ----------

    @Column({ type: "datetime", nullable: true })
    ai_generated_at: Date | null;

    @Column({ type: "varchar", length: 100, nullable: true })
    ai_model: string | null;

    // Oxirgi marta qo'lda tahrirlagan ustoz
    @ManyToOne(() => User, { nullable: true, onDelete: "SET NULL" })
    @JoinColumn({ name: "edited_by_id" })
    edited_by: User | null;

    @Column({ type: "datetime", nullable: true })
    edited_at: Date | null;

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;
}
