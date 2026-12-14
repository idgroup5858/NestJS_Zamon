import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ReportController } from './report.controller';
import { ReportService } from './report.service';
import { ReportAiService } from './report_ai.service';
import { StudentReport } from './entities/student_report.entity';
import { Student } from 'src/student/entities/student.entity';
import { BasicGrade } from 'src/basic_grade/entities/basic_grade.entity';
import { BehaviorGrade } from 'src/behavior_grade/entities/behavior_grade.entity';
import { UserSubject } from 'src/user/entities/usersubject.entity';

// GEMINI_API_KEY va GEMINI_MODEL .env dan o'qiladi (AI chat bilan bir xil)
@Module({
  imports: [TypeOrmModule.forFeature([StudentReport, Student, BasicGrade, BehaviorGrade, UserSubject])],
  controllers: [ReportController],
  providers: [ReportService, ReportAiService],
})
export class ReportModule { }
