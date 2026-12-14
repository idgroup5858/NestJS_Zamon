import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ReportController } from './report.controller';
import { ReportService } from './report.service';
import { Student } from 'src/student/entities/student.entity';
import { Subject } from 'src/subject/entities/subject.entity';
import { BasicGrade } from 'src/basic_grade/entities/basic_grade.entity';
import { BehaviorGrade } from 'src/behavior_grade/entities/behavior_grade.entity';
import { UserSubject } from 'src/user/entities/usersubject.entity';

// Faqat o'qiydi: yangi jadval yo'q
@Module({
  imports: [TypeOrmModule.forFeature([Student, Subject, BasicGrade, BehaviorGrade, UserSubject])],
  controllers: [ReportController],
  providers: [ReportService],
})
export class ReportModule { }
