import { Type } from "class-transformer";
import { IsArray, IsInt, IsOptional, IsString, MaxLength, Min, ValidateNested } from "class-validator";

export class SubjectNoteDto {
    @IsInt()
    subject_id: number;

    @IsString()
    @MaxLength(1000)
    teacher_note: string;

    @IsString()
    @MaxLength(1000)
    direction: string;
}

export class BehaviorNoteDto {
    @IsString()
    @MaxLength(100)
    direction: string;

    @IsString()
    @MaxLength(1000)
    status: string;
}

export class ReportGoalDto {
    @IsString()
    @MaxLength(100)
    area: string;

    @IsString()
    @MaxLength(1000)
    goal: string;

    @IsString()
    @MaxLength(1000)
    steps: string;

    @IsString()
    @MaxLength(200)
    deadline: string;

    @IsString()
    @MaxLength(1000)
    success_criteria: string;
}

// Ustoz hisobotdagi istalgan maydonni o'zgartiradi. Faqat yuborilgan maydonlar yangilanadi.
// Massivlar (subject_notes, behavior_notes, goals) to'liq almashtiriladi.
export class UpdateStudentReportDto {

    // ---------- Qo'lda ----------
    @IsOptional() @IsString() @MaxLength(50)
    quarter?: string | null;

    @IsOptional() @IsString() @MaxLength(255)
    monthly_theme?: string | null;

    @IsOptional() @IsInt() @Min(0)
    attended_days?: number | null;

    @IsOptional() @IsInt() @Min(0)
    absent_excused?: number | null;

    @IsOptional() @IsInt() @Min(0)
    absent_unexcused?: number | null;

    @IsOptional() @IsInt() @Min(0)
    late_count?: number | null;

    @IsOptional() @IsString() @MaxLength(500)
    club_activity?: string | null;

    @IsOptional() @IsString() @MaxLength(3000)
    student_opinion?: string | null;

    @IsOptional() @IsString() @MaxLength(3000)
    parent_opinion?: string | null;

    // ---------- AI yozgan ----------
    @IsOptional() @IsString() @MaxLength(3000)
    overall_comment?: string | null;

    @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => SubjectNoteDto)
    subject_notes?: SubjectNoteDto[];

    @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => BehaviorNoteDto)
    behavior_notes?: BehaviorNoteDto[];

    @IsOptional() @IsString() @MaxLength(3000)
    academic_strengths?: string | null;

    @IsOptional() @IsString() @MaxLength(3000)
    practical_skills?: string | null;

    @IsOptional() @IsString() @MaxLength(3000)
    behavior_achievements?: string | null;

    @IsOptional() @IsString() @MaxLength(3000)
    development_needs?: string | null;

    @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ReportGoalDto)
    goals?: ReportGoalDto[];

    @IsOptional() @IsString() @MaxLength(3000)
    mentor_conclusion?: string | null;

    @IsOptional() @IsString() @MaxLength(3000)
    parent_recommendation?: string | null;

    @IsOptional() @IsString() @MaxLength(3000)
    school_family_agreement?: string | null;
}
