import { Controller, Get, Param, ParseIntPipe, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ReportService } from './report.service';

// Token bilan ishlaydi (Authorization: Bearer <accessToken>)
@UseGuards(AuthGuard('jwt'))
@Controller('report')
export class ReportController {
  constructor(private readonly reportService: ReportService) { }

  // GET http://localhost:3001/report/student/5?start=2026-11-01&end=2026-12-31
  // start/end berilmasa barcha davr olinadi (o'sish hisoblanmaydi)
  @Get('student/:id')
  studentReport(
    @Param('id', ParseIntPipe) id: number,
    @Query('start') start?: string,
    @Query('end') end?: string,
  ) {
    return this.reportService.studentReport(id, start, end);
  }
}
