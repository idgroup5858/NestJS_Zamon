import {
  BadGatewayException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BehaviorNote, ReportGoal, SubjectNote } from './entities/student_report.entity';

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_MODEL = 'gemini-2.5-flash';
const REQUEST_TIMEOUT_MS = 90_000;
const NO_DATA = "Kuzatuv ma'lumoti yetarli emas";

// Docx'dagi "04 | SHAXS KAMOLOTI VA TARBIYA KUZATUVI" yo'nalishlari (tartibi bilan)
export const BEHAVIOR_DIRECTIONS = [
  { direction: 'Hurmat va muomala', description: 'Boshqalarni tinglaydi, odob bilan gapiradi.' },
  { direction: "Rostgo'ylik va halollik", description: "To'g'ri so'zlaydi, xatosini tan oladi." },
  { direction: "Tartib va mas'uliyat", description: 'Qoidalar, kelishuv va vazifalarga amal qiladi.' },
  { direction: 'Shukronalik va mehr', description: 'Yordamni qadrlaydi, minnatdorlik bildiradi.' },
  { direction: 'Mustaqillik va ijodkorlik', description: 'Vazifani yakunlaydi, yangi yechim izlaydi.' },
  { direction: 'Hissiyotlarni boshqarish', description: "Qiyin vaziyatda o'zini boshqarishga intiladi." },
  { direction: "Hamkorlik va o'zini baholash", description: "Jamoaga hissa qo'shadi, xatosidan xulosa oladi." },
];

// Docx'dagi "07 | KEYINGI CHORAK UCHUN INDIVIDUAL MAQSADLAR" qatorlari
export const GOAL_AREAS = ['Bilim', 'Odob-axloq', "Mas'uliyat / qadriyat"];

// AI to'ldiradigan maydonlar
export type AiConclusions = {
  overall_comment: string;
  subject_notes: SubjectNote[];
  behavior_notes: BehaviorNote[];
  academic_strengths: string;
  practical_skills: string;
  behavior_achievements: string;
  development_needs: string;
  goals: ReportGoal[];
  mentor_conclusion: string;
  parent_recommendation: string;
  school_family_agreement: string;
};

const STR = { type: 'STRING' };
const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    overall_comment: STR,
    subject_notes: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { subject_id: { type: 'INTEGER' }, teacher_note: STR, direction: STR },
        required: ['subject_id', 'teacher_note', 'direction'],
      },
    },
    behavior_notes: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { direction: STR, status: STR },
        required: ['direction', 'status'],
      },
    },
    academic_strengths: STR,
    practical_skills: STR,
    behavior_achievements: STR,
    development_needs: STR,
    goals: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { area: STR, goal: STR, steps: STR, deadline: STR, success_criteria: STR },
        required: ['area', 'goal', 'steps', 'deadline', 'success_criteria'],
      },
    },
    mentor_conclusion: STR,
    parent_recommendation: STR,
    school_family_agreement: STR,
  },
  required: [
    'overall_comment', 'subject_notes', 'behavior_notes', 'academic_strengths', 'practical_skills',
    'behavior_achievements', 'development_needs', 'goals', 'mentor_conclusion', 'parent_recommendation',
    'school_family_agreement',
  ],
};

const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';
const same = (a: unknown, b: string) => typeof a === 'string' && a.trim().toLowerCase() === b.toLowerCase();

// Hisobot ma'lumotlaridan (baholar, mezonlar, xulq) AI xulosalarini yozadi
@Injectable()
export class ReportAiService {
  private readonly logger = new Logger(ReportAiService.name);

  constructor(private readonly configService: ConfigService) { }

  get model(): string {
    return (this.configService.get<string>('GEMINI_MODEL') || DEFAULT_MODEL).trim().replace(/^models\//, '');
  }

  async generate(report: any): Promise<AiConclusions> {
    const raw = await this.callGemini(this.buildInput(report));
    return this.sanitize(raw, report);
  }

  // AI ga faqat kerakli ma'lumot boradi: familiya, otasining ismi, telefonlar yuborilmaydi
  private buildInput(report: any) {
    return {
      student_first_name: report.student.first_name,
      class_name: report.student.class?.name ?? null,
      academic_year: report.academic_year,
      period: report.period,
      overall: report.overall,
      subjects: report.subjects.map((s: any) => ({
        subject_id: s.subject_id,
        name: s.name,
        grades_count: s.grades_count,
        percent: s.percent,
        mark: s.mark,
        status: s.status,
        growth: s.growth,
        criteria: s.criteria.map((c: any) => ({ name: c.name, percent: c.percent, grades_count: c.grades_count })),
        teacher_comments: s.comments.map((c: any) => c.comment),
      })),
      behavior: {
        records_count: report.behavior.records_count,
        criteria: report.behavior.criteria.map((c: any) => ({
          criteria_type: c.criteria_type,
          counts: c.counts,
          last_grade: c.last_grade,
          comments: c.comments.map((x: any) => x.comment),
        })),
        overall_comments: report.behavior.overall_comments.map((c: any) => c.comment),
      },
      strengths: report.strengths.map((s: any) => s.name),
      needs_support: report.needs_support.map((s: any) => s.name),
      behavior_directions: BEHAVIOR_DIRECTIONS,
      goal_areas: GOAL_AREAS,
    };
  }

  private buildSystemPrompt(): string {
    return [
      "Siz ZAMON MAKTABI sinf rahbari (mentor) yordamchisisiz. \"O'quvchi rivojlanish hisoboti\" uchun xulosalarni yozasiz. Hisobot ota-onaga beriladi va A4 varaqqa chop etiladi.",
      "Maktab shiori: \"HAQIQIY INSON BO'L! Bilim + Odob-axloq + Mas'uliyat + Qadriyat\".",
      '',
      'Qoidalar:',
      "1. Faqat berilgan JSON ma'lumotlarga tayaning. Ma'lumotda yo'q fakt, voqea, raqam, baho, to'garak, qiziqish yoki davomatni to'qimang.",
      "2. Baholar 1–5 shkalada, percent = o'rtacha baho × 20. Baholar soni kam bo'lsa (1–2 ta), xulosani ehtiyotkor yozing.",
      "3. O'zbek tilida, lotin yozuvida yozing. Markdown, emoji va ro'yxat belgilarisiz oddiy matn. O'quvchini ismi bilan yoki \"o'quvchi\" deb ataysiz, familiyasini yozmaysiz.",
      "4. Ohang: ijobiy va konstruktiv. Yutuqni e'tirof eting, kamchilikni o'rganish imkoniyati sifatida yozing. Ayblovchi so'zlar ishlatmang.",
      "5. Jadval kataklari qisqa bo'lsin: teacher_note, direction va status 150 belgidan, qolgan matnlar 1–3 gapdan (350 belgidan) oshmasin.",
      "6. subject_notes: subjects'dagi har bir fan uchun bittadan, xuddi shu subject_id bilan. teacher_note — natija va dalil (mezonlar, ustoz izohlari asosida). direction — keyingi chorakda nimani rivojlantirish kerak (eng zaif mezondan kelib chiqib). Fandan baho bo'lmasa teacher_note: \"Bu davrda baho qo'yilmagan.\", direction esa fan uchun umumiy tavsiya.",
      `7. behavior_notes: behavior_directions'dagi 7 yo'nalishning har biri uchun bittadan, tartibi va nomi aynan berilganidek. Dalil sifatida xulq-atvor baholari (criteria_type ma'nosi bo'yicha yo'nalishga moslang) va "Tarbiya" fanining mezonlaridan foydalaning. Dalil bo'lmasa status: "${NO_DATA}".`,
      "8. academic_strengths — fanlardagi kuchli jihatlar; practical_skills — amaliy/ijodiy qobiliyatlar (texnologiya, jismoniy tarbiya, ijodiy mezonlar); behavior_achievements — odob-axloqdagi yutuqlar; development_needs — rivojlantirish kerak bo'lgan jihatlar. Dalil bo'lmasa: \"Ma'lumot yetarli emas.\"",
      "9. goals: goal_areas'dagi 3 yo'nalish uchun bittadan, area aynan berilganidek. goal — aniq va o'lchanadigan maqsad; steps — amaliy qadam va mas'ul (o'quvchi, ustoz yoki ota-ona); deadline — keyingi chorak ichidagi muddat; success_criteria — natijani qanday tekshirish (masalan foiz yoki baho).",
      '10. mentor_conclusion — 2–3 gapli umumiy xulosa; parent_recommendation — uyda qilinadigan 1–3 ta amaliy tavsiya; school_family_agreement — maktab va oila birga qiladigan 1–2 ta kelishuv.',
      "11. overall_comment — umumiy foiz, baho va o'sish haqida 1–2 gap.",
    ].join('\n');
  }

  private async callGemini(input: any): Promise<any> {
    const apiKey = this.configService.get<string>('GEMINI_API_KEY');
    if (!apiKey) {
      throw new ServiceUnavailableException('AI sozlanmagan: .env faylida GEMINI_API_KEY topilmadi!');
    }

    const body = {
      systemInstruction: { parts: [{ text: this.buildSystemPrompt() }] },
      contents: [{ role: 'user', parts: [{ text: `Hisobot ma'lumotlari:\n${JSON.stringify(input)}` }] }],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
      },
    };

    let response: Awaited<ReturnType<typeof fetch>>;
    try {
      response = await fetch(`${GEMINI_URL}/${this.model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.error(`Gemini'ga ulanib bo'lmadi: ${error.message}`);
      throw new ServiceUnavailableException("AI xizmatiga ulanib bo'lmadi, birozdan keyin qayta urinib ko'ring.");
    }

    const data: any = await response.json().catch(() => null);
    if (!response.ok) {
      const reason = data?.error?.message ?? response.statusText;
      this.logger.error(`Gemini xatosi (${response.status}): ${reason}`);
      if (response.status === 429) {
        throw new HttpException("AI so'rovlar limiti tugadi, birozdan keyin qayta urinib ko'ring.", HttpStatus.TOO_MANY_REQUESTS);
      }
      throw new BadGatewayException(`AI xizmatidan javob olishda xatolik: ${reason}`);
    }

    const parts = data?.candidates?.[0]?.content?.parts;
    const json = Array.isArray(parts)
      ? parts.filter((p: any) => typeof p.text === 'string' && !p.thought).map((p: any) => p.text).join('')
      : '';
    try {
      return JSON.parse(json);
    } catch {
      const reason = data?.promptFeedback?.blockReason ?? data?.candidates?.[0]?.finishReason ?? 'UNKNOWN';
      this.logger.warn(`Gemini JSON qaytarmadi: ${reason}`);
      throw new BadGatewayException("AI xulosa tayyorlay olmadi, qayta urinib ko'ring.");
    }
  }

  // AI javobini hisobot tuzilishiga keltiramiz: fanlar, 7 yo'nalish va 3 maqsad har doim to'liq va tartibda
  private sanitize(raw: any, report: any): AiConclusions {
    const subjectNotes: any[] = Array.isArray(raw?.subject_notes) ? raw.subject_notes : [];
    const behaviorNotes: any[] = Array.isArray(raw?.behavior_notes) ? raw.behavior_notes : [];
    const goals: any[] = Array.isArray(raw?.goals) ? raw.goals : [];

    return {
      overall_comment: text(raw?.overall_comment, 1000),
      subject_notes: report.subjects.map((s: any) => {
        const note = subjectNotes.find((n) => Number(n?.subject_id) === s.subject_id);
        return {
          subject_id: s.subject_id,
          teacher_note: text(note?.teacher_note, 500),
          direction: text(note?.direction, 500),
        };
      }),
      // Nomi bo'yicha moslanadi; tartib bo'yicha faqat AI aynan 7 ta qaytargan bo'lsa (nomini biroz o'zgartirgan holat)
      behavior_notes: BEHAVIOR_DIRECTIONS.map(({ direction }, i) => {
        const note = behaviorNotes.find((n) => same(n?.direction, direction))
          ?? (behaviorNotes.length === BEHAVIOR_DIRECTIONS.length ? behaviorNotes[i] : undefined);
        return { direction, status: text(note?.status, 500) || NO_DATA };
      }),
      academic_strengths: text(raw?.academic_strengths, 1000),
      practical_skills: text(raw?.practical_skills, 1000),
      behavior_achievements: text(raw?.behavior_achievements, 1000),
      development_needs: text(raw?.development_needs, 1000),
      goals: GOAL_AREAS.map((area, i) => {
        const goal = goals.find((g) => same(g?.area, area))
          ?? (goals.length === GOAL_AREAS.length ? goals[i] : undefined);
        return {
          area,
          goal: text(goal?.goal, 500),
          steps: text(goal?.steps, 500),
          deadline: text(goal?.deadline, 100),
          success_criteria: text(goal?.success_criteria, 500),
        };
      }),
      mentor_conclusion: text(raw?.mentor_conclusion, 1000),
      parent_recommendation: text(raw?.parent_recommendation, 1000),
      school_family_agreement: text(raw?.school_family_agreement, 1000),
    };
  }
}
