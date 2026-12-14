import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ReportService } from './report.service';
import { UpdateStudentReportDto } from './dto/update-student_report.dto';

// Token bilan ishlaydi (Authorization: Bearer <accessToken>)
@UseGuards(AuthGuard('jwt'))
@Controller('report')
export class ReportController {
  constructor(private readonly reportService: ReportService) { }

  // GET http://localhost:3001/report/student/5?start=2026-11-01&end=2026-12-31
  // Shu davr uchun xulosa hali bo'lmasa AI yozib saqlaydi (birinchi ochilishda bir necha soniya ketadi)
  // start/end berilmasa faqat baholar qaytadi, AI xulosa yozilmaydi
  @Get('student/:id')
  studentReport(
    @Param('id', ParseIntPipe) id: number,
    @Query('start') start?: string,
    @Query('end') end?: string,
  ) {
    return this.reportService.studentReport(id, start, end);
  }

  // POST http://localhost:3001/report/student/5/generate?start=2026-11-01&end=2026-12-31
  // AI xulosalarni qaytadan yozadi (qo'lda kiritilgan davomat, fikrlar saqlanadi)
  @Post('student/:id/generate')
  regenerate(
    @Param('id', ParseIntPipe) id: number,
    @Query('start') start?: string,
    @Query('end') end?: string,
  ) {
    return this.reportService.regenerate(id, start, end);
  }

  // PATCH http://localhost:3001/report/update/12   { "mentor_conclusion": "...", "attended_days": 40 }
  // 12 - javobdagi conclusions.id
  @Patch('update/:id')
  update(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateStudentReportDto,
  ) {
    return this.reportService.update(id, Number(req.user.id), dto);
  }
}
