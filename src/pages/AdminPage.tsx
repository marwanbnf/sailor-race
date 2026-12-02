import { useState, useEffect, useRef } from "react";
import riyadaMarkUrl from "../assets/riyada/mark.png";
import { createPortal } from "react-dom";
import * as wsClient from "../websocket/websocketClient";
import { suggestHifz, suggestMurajaa, type WirdDay, type WirdPoint, type WirdSuggestion } from "../utils/wird.js";


// ── Types ──────────────────────────────────────────────────────────────
interface Team {
  id: string;
  points: number;
  color: string;
  name?: string;
  slot?: number;
  version?: number;
  /**
   * Canonical board position received from the server.
   * New values are stored in square-index units:
   * 0 = start, 1 = 50 points, 4 = 200 points.
   */
  position?: number;
  roundPoints?: number;
}

interface ToastData {
  msg: string;
  ok: boolean;
}

interface LastAction {
  teamId: string;
  teamName: string;
  teamColor: string;
  /**
   * Delta actually applied to the race total. In normal registration this is
   * the same as the displayed points. In replacement it can be negative.
   */
  points: number;
  /** Points to show in DisplayPage announcement without changing race totals. */
  displayPoints?: number;
  /** Actual race delta, used by undo when displayPoints differs from points. */
  deltaPoints?: number;
  /** True when this is only a re-show of an old registration. */
  displayOnly?: boolean;
  /** نسخة العرض ثابتة حالياً على النسخة الوحيدة. */
  version?: number;
  studentName: string;
  createdAt: number;
}

interface RegistrationPayload {
  studentName: string;
  teamId: string;
  teamName: string;
  date: string;
  hudur: boolean | null;
  hifzFrom: string | null;
  hifzTo: string | null;
  hifzScore: number | string | null;
  muraFrom: string | null;
  muraTo: string | null;
  muraScore: number | string | null;
  haqiba: boolean | string | null;
  istima: boolean | string | null;
  totalPoints: number;
  notes: string;
  /** بنود التسجيل الديناميكية: تعريف البنود وقيمها يرسل مع كل حفظ. */
  regItems?: RegItem[];
  itemValues?: Record<string, any>;
}

type RegItemType = "points" | "yesno" | "range" | "rating";

// بند تسجيل يحدده المعلم من الإعدادات ويتزامن على كل الأجهزة.
interface RegItem {
  id: string;
  label: string;
  type: RegItemType;
  points: number;
  /** خيارات النقاط لبند «إضافة نقاط». مثال: [10, 20, 35]. */
  options?: number[];
}

// قيمة بند داخل نموذج التسجيل — كل نوع يستخدم الحقول المناسبة له.
interface RegItemValue {
  on: boolean;           // توافق مع النسخ القديمة لبند points
  value: boolean | null; // type=yesno: نعم/لا
  range: SurahRange;     // type=range: من/إلى
  absent: boolean;       // type=range: لم يسمع
  none?: boolean;        // الحفظ فقط: «لا يوجد» — يأخذ نفس نقاط المراجعة
  score: number | null;  // type=range: النقاط المختارة لهذا الطالب (تكفي بدون اختيار السورة)
  selectedPoints: number | null; // type=points: اختيار واحد من الخيارات الرسمية
  manualPoints: number | null;   // type=rating: المعلم يكتب النقاط وقت التسجيل
}


interface StudentProfile {
  name: string;
  track: Exclude<FirstCircleTrack, null> | null;
  trackLabel: string;
}

interface SchoolClass {
  id: string;
  classId: string;
  name: string;
  className: string;
  sheetId: number;
  slot: number;
  version: 1;
  displayVersion: 1;
  students: string[];
}


type FirstCircleTrack = "nurania" | "tilawa" | "hifz-review" | null;
type FirstCircleScore = number | "absent" | null;

// ── Constants ──────────────────────────────────────────────────────────
// مسارات حلقة أولى: المعلم يختار المسار وقت التسجيل (بدون عمود في الشيت).
const ENABLE_FIRST_CIRCLE_TRACKS = true;

// آخر مسار اختاره المعلم لكل طالب في حلقة أولى، محفوظ في هذا الجهاز فقط.
const FIRST_CIRCLE_TRACKS_KEY = "sailor-race:first-circle-tracks-v1";

function readRememberedTrack(studentName: string): Exclude<FirstCircleTrack, null> | null {
  try {
    const map = JSON.parse(localStorage.getItem(FIRST_CIRCLE_TRACKS_KEY) || "{}");
    const value = map?.[studentName];
    return value ? normalizeFirstCircleTrack(value) : null;
  } catch {
    return null;
  }
}

function rememberTrack(studentName: string, track: Exclude<FirstCircleTrack, null>) {
  try {
    const map = JSON.parse(localStorage.getItem(FIRST_CIRCLE_TRACKS_KEY) || "{}") || {};
    map[studentName] = track;
    localStorage.setItem(FIRST_CIRCLE_TRACKS_KEY, JSON.stringify(map));
  } catch {
    // التخزين المحلي اختياري
  }
}

const FIRST_CIRCLE_TRACKS: { id: Exclude<FirstCircleTrack, null>; label: string; icon: string }[] = [
  { id: "nurania", label: "القاعدة النورانية", icon: "🔤" },
  { id: "tilawa", label: "التلاوة", icon: "📖" },
  { id: "hifz-review", label: "الحفظ والمراجعة", icon: "🕌" },
];

function normalizeFirstCircleTrack(value: unknown): Exclude<FirstCircleTrack, null> {
  const text = String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

  if (text === "nurania" || text.includes("نوراني")) return "nurania";
  if (text === "tilawa" || text.includes("تلاو")) return "tilawa";
  return "hifz-review";
}

function getFirstCircleTrackMeta(track: FirstCircleTrack) {
  return FIRST_CIRCLE_TRACKS.find((item) => item.id === track) || FIRST_CIRCLE_TRACKS[2];
}

const NURANIA_LESSONS = [
  "الدرس الأول", "الدرس الثاني", "الدرس الثالث", "الدرس الرابع", "الدرس الخامس",
  "الدرس السادس", "الدرس السابع", "الدرس الثامن", "الدرس التاسع", "الدرس العاشر",
  "الدرس الحادي عشر", "الدرس الثاني عشر", "الدرس الثالث عشر", "الدرس الرابع عشر",
  "الدرس الخامس عشر", "الدرس السادس عشر", "الدرس السابع عشر",
];

const LEGACY_TEAM_NAMES: Record<string, string> = {
  blue:   "حلقة أولى",
  red:    "حلقة ثاني",
  green:  "حلقة ثالث",
  purple: "حلقة رابع",
};

const CLASS_COLOR_PALETTE = [
  "#3B82F6", // أزرق
  "#EF4444", // أحمر
  "#22C55E", // أخضر
  "#8B5CF6", // بنفسجي
  "#F97316", // برتقالي
  "#06B6D4", // سماوي
  "#14B8A6", // تركوازي
  "#D97706", // ذهبي غامق
] as const;

function classColorBySlot(slot?: number, _version?: number): string {
  const safeSlot = Number(slot || 0);
  const localIndex = Math.max(0, safeSlot - 1);
  return CLASS_COLOR_PALETTE[localIndex % 5];
}
const DISPLAY_EVENT_STORAGE_KEY = "sailor-race:display-event";
const DISPLAY_EVENT_CHANNEL = "sailor-race-display-events";

function publishLocalDisplayEvent(action: LastAction) {
  if (typeof window === "undefined") return;

  const event = {
    ...action,
    eventId: `${action.createdAt || Date.now()}-${Math.random().toString(36).slice(2)}`,
    createdAt: action.createdAt || Date.now(),
  };

  try {
    window.localStorage.setItem(DISPLAY_EVENT_STORAGE_KEY, JSON.stringify(event));
  } catch (err) {
    console.warn("Display localStorage event skipped:", err);
  }

  try {
    const channel = new BroadcastChannel(DISPLAY_EVENT_CHANNEL);
    channel.postMessage(event);
    channel.close();
  } catch (err) {
    // BroadcastChannel غير مدعوم في بعض المتصفحات؛ localStorage يكفي كاحتياط.
  }
}


const SCORE_STORAGE_KEY = "sailor-race:persistent-team-points";
const RESET_STORAGE_KEY = "sailor-race:last-reset-at";
const RESET_GRACE_MS = 12000;

function storageAvailable(): boolean {
  return typeof window !== "undefined" && !!window.localStorage;
}

function safeNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}


const POINTS_PER_SQUARE = 500;
const TOTAL_POSITIONS = 13;
const POSITION_EPSILON = 0.0001;

function formatPoints(value: number): string {
  const safeValue = Number.isFinite(value) ? value : 0;
  return Math.ceil(safeValue).toLocaleString();
}

function pointsToIndex(pts: number): number {
  const maxIndex = TOTAL_POSITIONS - 1;
  const safePts = Number.isFinite(pts) ? pts : 0;
  return Math.max(0, Math.min(safePts / POINTS_PER_SQUARE, maxIndex));
}

function indexToPoints(index: number): number {
  return index * POINTS_PER_SQUARE;
}

function storedPositionToIndex(
  rawPosition: number | undefined,
  fallbackPoints?: number,
): number {
  const raw = Number(rawPosition ?? 0);
  if (!Number.isFinite(raw) || raw <= 0) return 0;

  const maxIndex = TOTAL_POSITIONS - 1;
  const safeFallbackPoints = Number(fallbackPoints ?? NaN);

  if (raw > maxIndex) return pointsToIndex(raw);

  if (
    Number.isFinite(safeFallbackPoints) &&
    Math.abs(raw - safeFallbackPoints) <= POSITION_EPSILON &&
    Math.abs(raw - pointsToIndex(safeFallbackPoints)) > POSITION_EPSILON
  ) {
    return pointsToIndex(raw);
  }

  return Math.max(0, Math.min(raw, maxIndex));
}

function getTeamLocationPoints(team: Team): number {
  return indexToPoints(storedPositionToIndex(team.position, team.points));
}

function readStoredScores(): Record<string, number> {
  if (!storageAvailable()) return {};
  try {
    const raw = window.localStorage.getItem(SCORE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeStoredScoresFromTeams(teams: Team[]) {
  if (!storageAvailable()) return;
  const scores: Record<string, number> = {};
  teams.forEach((team) => {
    scores[team.id] = Math.max(0, safeNumber(team.points));
  });
  window.localStorage.setItem(SCORE_STORAGE_KEY, JSON.stringify(scores));
}

function markScoreReset() {
  if (!storageAvailable()) return;
  window.localStorage.removeItem(SCORE_STORAGE_KEY);
  window.localStorage.setItem(RESET_STORAGE_KEY, String(Date.now()));
}

function isRecentScoreReset(): boolean {
  if (!storageAvailable()) return false;
  const resetAt = safeNumber(window.localStorage.getItem(RESET_STORAGE_KEY));
  return resetAt > 0 && Date.now() - resetAt < RESET_GRACE_MS;
}

function isFullZeroResetState(teams: Team[]): boolean {
  return (
    teams.length > 0 &&
    teams.every(
      (team) =>
        safeNumber(team.points) === 0 &&
        safeNumber((team as Team & { position?: number }).position) === 0,
    )
  );
}

function mergeTeamsWithPersistentScores(incomingTeams: Team[], previousTeams: Team[]): Team[] {
  if (incomingTeams.length === 0) return incomingTeams;

  if (isFullZeroResetState(incomingTeams) || isRecentScoreReset()) {
    if (storageAvailable()) window.localStorage.removeItem(SCORE_STORAGE_KEY);
    return incomingTeams.map((team) => ({ ...team, points: safeNumber(team.points) }));
  }

  const storedScores = readStoredScores();
  const previousById = new Map(previousTeams.map((team) => [team.id, team]));

  const merged = incomingTeams.map((team) => {
    const incomingPoints = safeNumber(team.points);
    const previousPoints = safeNumber(previousById.get(team.id)?.points);
    const storedPoints = safeNumber(storedScores[team.id]);

    // نحافظ على النقاط إذا أرسل السيرفر صفر بالغلط بعد تحريك السفن.
    // التصفير الحقيقي يتم فقط من زر إعادة/تصفير اللعبة.
    const preservedPoints = Math.max(previousPoints, storedPoints);
    const points = incomingPoints === 0 && preservedPoints > 0 ? preservedPoints : incomingPoints;

    return { ...team, points };
  });

  writeStoredScoresFromTeams(merged);
  return merged;
}
const MEDALS = ["🥇", "🥈", "🥉", "🏅"];

type TeamStudents = Record<string, StudentProfile[]>;

function normalizeSchoolClasses(payload: any): SchoolClass[] {
  const rawClasses = Array.isArray(payload?.classes) ? payload.classes : [];
  const seen = new Set<string>();

  return rawClasses
    .map((item: any): SchoolClass | null => {
      const classId = String(item?.classId || item?.id || "").trim();
      const className = String(item?.className || item?.name || "").trim();
      const sheetId = Number(item?.sheetId);
      const slot = Number(item?.slot);
      if (!classId || !className || !Number.isFinite(sheetId) || !Number.isFinite(slot)) return null;
      // النظام الحالي ثابت على خمسة فصول فقط وفي نسخة عرض واحدة.
      if (slot < 1 || slot > 5) return null;
      if (seen.has(classId)) return null;
      seen.add(classId);

      const students: string[] = Array.isArray(item?.students)
        ? Array.from(new Set<string>(
            item.students
              .map((name: unknown) => String(name || "").trim())
              .filter((name: string) => name.length > 0),
          ))
        : [];

      return {
        id: classId,
        classId,
        name: className,
        className,
        sheetId,
        slot,
        version: 1,
        displayVersion: 1,
        students,
      };
    })
    .filter((item: SchoolClass | null): item is SchoolClass => item !== null)
    .sort((a: SchoolClass, b: SchoolClass) => a.slot - b.slot);
}

// ── كاش الفصول ──────────────────────────────────────────────────────────
// نحفظ آخر نسخة ناجحة من getClasses في المتصفح حتى تفتح صفحة الأدمن فوراً
// بآخر البيانات بدل انتظار Google Sheets، ويتم التحديث في الخلفية.
const CLASSES_CACHE_KEY = "sailor-race:classes-cache-v1";

function readCachedClasses(): SchoolClass[] {
  if (!storageAvailable()) return [];
  try {
    const raw = window.localStorage.getItem(CLASSES_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return normalizeSchoolClasses(Array.isArray(parsed) ? { classes: parsed } : parsed);
  } catch {
    return [];
  }
}

function writeCachedClasses(classes: SchoolClass[]) {
  if (!storageAvailable()) return;
  try {
    window.localStorage.setItem(CLASSES_CACHE_KEY, JSON.stringify(classes));
  } catch {
    // تجاهل أخطاء التخزين (مثل وضع التصفح الخاص)
  }
}

function loadClassesFromSheets(url: string): Promise<SchoolClass[]> {
  return new Promise((resolve, reject) => {
    if (!url.includes("script.google.com")) {
      resolve([]);
      return;
    }
    if (typeof window === "undefined" || typeof document === "undefined") {
      resolve([]);
      return;
    }

    const callbackName = `__sailorClasses_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const script = document.createElement("script");
    let done = false;
    let timer: number | undefined;

    const cleanup = () => {
      if (done) return;
      done = true;
      if (timer !== undefined) window.clearTimeout(timer);
      delete (window as any)[callbackName];
      if (script.parentNode) script.parentNode.removeChild(script);
    };

    timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("انتهت مهلة تحميل الفصول؛ تأكد من نشر Apps Script الجديد"));
    }, 30000);

    (window as any)[callbackName] = (payload: any) => {
      const classes = normalizeSchoolClasses(payload);
      cleanup();
      if (payload?.status === "error") {
        reject(new Error(payload?.message || "تعذر تحميل الفصول من Google Sheets"));
        return;
      }
      resolve(classes);
    };

    script.onerror = () => {
      cleanup();
      reject(new Error("تعذر تحميل الفصول من Google Sheets"));
    };

    const separator = url.includes("?") ? "&" : "?";
    script.src = `${url}${separator}action=getClasses&callback=${encodeURIComponent(callbackName)}&_=${Date.now()}`;
    document.body.appendChild(script);
  });
}


function callAppsScriptJsonp(
  url: string,
  action: string,
  params: Record<string, string> = {},
  timeoutMs = 25000,
): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!url.includes("script.google.com")) {
      reject(new Error("رابط Apps Script غير مضبوط"));
      return;
    }
    if (typeof window === "undefined" || typeof document === "undefined") {
      reject(new Error("لا يمكن تنفيذ العملية من هذا المتصفح"));
      return;
    }

    const callbackName = `__sailorAction_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const script = document.createElement("script");
    let done = false;
    let timer: number | undefined;

    const cleanup = () => {
      if (done) return;
      done = true;
      if (timer !== undefined) window.clearTimeout(timer);
      delete (window as any)[callbackName];
      if (script.parentNode) script.parentNode.removeChild(script);
    };

    timer = window.setTimeout(() => {
      cleanup();
      const error: any = new Error("انتهت مهلة تنفيذ أمر Google Sheets؛ تأكد من نشر Apps Script الجديد ثم جرّب مرة أخرى");
      error.code = "timeout";
      reject(error);
    }, timeoutMs);

    (window as any)[callbackName] = (payload: any) => {
      cleanup();
      resolve(payload);
    };

    script.onerror = () => {
      cleanup();
      reject(new Error("تعذر الاتصال بـ Google Sheets"));
    };

    const query = new URLSearchParams({
      action,
      callback: callbackName,
      _: String(Date.now()),
      ...params,
    });

    const separator = url.includes("?") ? "&" : "?";
    script.src = `${url}${separator}${query.toString()}`;
    document.body.appendChild(script);
  });
}


// null = لم يسمع (تُستخدم لمسارات حلقة أولى الخاصة فقط)
const MEM_OPTIONS: (number | null)[] = [30, 25, 20, null];

// ── Quran Data ─────────────────────────────────────────────────────────
const SURAHS: { name: string; ayahs: number }[] = [
  { name: "الفاتحة", ayahs: 7 }, { name: "البقرة", ayahs: 286 }, { name: "آل عمران", ayahs: 200 },
  { name: "النساء", ayahs: 176 }, { name: "المائدة", ayahs: 120 }, { name: "الأنعام", ayahs: 165 },
  { name: "الأعراف", ayahs: 206 }, { name: "الأنفال", ayahs: 75 }, { name: "التوبة", ayahs: 129 },
  { name: "يونس", ayahs: 109 }, { name: "هود", ayahs: 123 }, { name: "يوسف", ayahs: 111 },
  { name: "الرعد", ayahs: 43 }, { name: "إبراهيم", ayahs: 52 }, { name: "الحجر", ayahs: 99 },
  { name: "النحل", ayahs: 128 }, { name: "الإسراء", ayahs: 111 }, { name: "الكهف", ayahs: 110 },
  { name: "مريم", ayahs: 98 }, { name: "طه", ayahs: 135 }, { name: "الأنبياء", ayahs: 112 },
  { name: "الحج", ayahs: 78 }, { name: "المؤمنون", ayahs: 118 }, { name: "النور", ayahs: 64 },
  { name: "الفرقان", ayahs: 77 }, { name: "الشعراء", ayahs: 227 }, { name: "النمل", ayahs: 93 },
  { name: "القصص", ayahs: 88 }, { name: "العنكبوت", ayahs: 69 }, { name: "الروم", ayahs: 60 },
  { name: "لقمان", ayahs: 34 }, { name: "السجدة", ayahs: 30 }, { name: "الأحزاب", ayahs: 73 },
  { name: "سبأ", ayahs: 54 }, { name: "فاطر", ayahs: 45 }, { name: "يس", ayahs: 83 },
  { name: "الصافات", ayahs: 182 }, { name: "ص", ayahs: 88 }, { name: "الزمر", ayahs: 75 },
  { name: "غافر", ayahs: 85 }, { name: "فصلت", ayahs: 54 }, { name: "الشورى", ayahs: 53 },
  { name: "الزخرف", ayahs: 89 }, { name: "الدخان", ayahs: 59 }, { name: "الجاثية", ayahs: 37 },
  { name: "الأحقاف", ayahs: 35 }, { name: "محمد", ayahs: 38 }, { name: "الفتح", ayahs: 29 },
  { name: "الحجرات", ayahs: 18 }, { name: "ق", ayahs: 45 }, { name: "الذاريات", ayahs: 60 },
  { name: "الطور", ayahs: 49 }, { name: "النجم", ayahs: 62 }, { name: "القمر", ayahs: 55 },
  { name: "الرحمن", ayahs: 78 }, { name: "الواقعة", ayahs: 96 }, { name: "الحديد", ayahs: 29 },
  { name: "المجادلة", ayahs: 22 }, { name: "الحشر", ayahs: 24 }, { name: "الممتحنة", ayahs: 13 },
  { name: "الصف", ayahs: 14 }, { name: "الجمعة", ayahs: 11 }, { name: "المنافقون", ayahs: 11 },
  { name: "التغابن", ayahs: 18 }, { name: "الطلاق", ayahs: 12 }, { name: "التحريم", ayahs: 12 },
  { name: "الملك", ayahs: 30 }, { name: "القلم", ayahs: 52 }, { name: "الحاقة", ayahs: 52 },
  { name: "المعارج", ayahs: 44 }, { name: "نوح", ayahs: 28 }, { name: "الجن", ayahs: 28 },
  { name: "المزمل", ayahs: 20 }, { name: "المدثر", ayahs: 56 }, { name: "القيامة", ayahs: 40 },
  { name: "الإنسان", ayahs: 31 }, { name: "المرسلات", ayahs: 50 }, { name: "النبأ", ayahs: 40 },
  { name: "النازعات", ayahs: 46 }, { name: "عبس", ayahs: 42 }, { name: "التكوير", ayahs: 29 },
  { name: "الانفطار", ayahs: 19 }, { name: "المطففين", ayahs: 36 }, { name: "الانشقاق", ayahs: 25 },
  { name: "البروج", ayahs: 22 }, { name: "الطارق", ayahs: 17 }, { name: "الأعلى", ayahs: 19 },
  { name: "الغاشية", ayahs: 26 }, { name: "الفجر", ayahs: 30 }, { name: "البلد", ayahs: 20 },
  { name: "الشمس", ayahs: 15 }, { name: "الليل", ayahs: 21 }, { name: "الضحى", ayahs: 11 },
  { name: "الشرح", ayahs: 8 }, { name: "التين", ayahs: 8 }, { name: "العلق", ayahs: 19 },
  { name: "القدر", ayahs: 5 }, { name: "البينة", ayahs: 8 }, { name: "الزلزلة", ayahs: 8 },
  { name: "العاديات", ayahs: 11 }, { name: "القارعة", ayahs: 11 }, { name: "التكاثر", ayahs: 8 },
  { name: "العصر", ayahs: 3 }, { name: "الهمزة", ayahs: 9 }, { name: "الفيل", ayahs: 5 },
  { name: "قريش", ayahs: 4 }, { name: "الماعون", ayahs: 7 }, { name: "الكوثر", ayahs: 3 },
  { name: "الكافرون", ayahs: 6 }, { name: "النصر", ayahs: 3 }, { name: "المسد", ayahs: 5 },
  { name: "الإخلاص", ayahs: 4 }, { name: "الفلق", ayahs: 5 }, { name: "الناس", ayahs: 6 },
];

// قائمة عرض السور داخل الاختيار: من الناس في الأعلى إلى البقرة في الأسفل.
// نحتفظ بترتيب SURAHS الأصلي للتخزين والتقارير، ونستخدم هذه القائمة للعرض فقط.
const PICKER_SURAHS = SURAHS
  .map((surah, index) => ({ ...surah, index }))
  .filter((surah) => surah.name !== "الفاتحة")
  .reverse();

// ── بنود التسجيل الثابتة ─────────────────────────────────────────────
// التسجيل ثابت على أربعة بنود فقط: الحفظ، المراجعة، الاستماع، إحضار الحقيبة.
// الحضور تلقائي: أي طالب يُسجَّل يُحسب حاضراً (+10 نقاط) بدون بند في النموذج.
const ATTENDANCE_LABEL = "الحضور";
const ATTENDANCE_POINTS = 10;
const FIXED_REG_ITEMS: RegItem[] = [
  { id: "hifz", label: "الحفظ", type: "range", points: 30 },
  { id: "murajaa", label: "المراجعة", type: "range", points: 30 },
  { id: "istima", label: "الاستماع", type: "yesno", points: 20 },
  { id: "haqiba", label: "إحضار الحقيبة", type: "yesno", points: 10 },
];
const DEFAULT_REG_ITEMS: RegItem[] = FIXED_REG_ITEMS;
const REG_ITEMS_CACHE_KEY = "sailor-race:reg-items-cache-v1";
const REG_ITEMS_TYPE_LABELS: Record<RegItemType, string> = {
  points: "➕ إضافة نقاط",
  yesno: "✅ نعم / لا",
  range: "📖 سورة من وإلى",
  rating: "✍️ تقييم",
};
// خيارات تقييم بند «سورة من وإلى» تُشتق من النقاط القصوى التي تحددها الإدارة.
// 30 تبقى 30/25/20 كما في النظام السابق، وأي رقم آخر يحصل على 3 درجات متناسبة.
function regItemRangePointsOptions(maxPoints: number): number[] {
  const max = Math.max(0, Math.round(safeNumber(maxPoints)));
  if (max <= 0) return [0];
  if (max === 30) return [30, 25, 20];
  return Array.from(
    new Set([
      max,
      Math.max(1, Math.round((max * 5) / 6)),
      Math.max(1, Math.round((max * 2) / 3)),
    ]),
  ).sort((a, b) => b - a);
}

function normalizePointOptions(raw: unknown, fallbackPoints = 0): number[] {
  const source = Array.isArray(raw) ? raw : [];
  const cleaned = Array.from(
    new Set(
      source
        .map((value) => Math.max(0, Math.round(safeNumber(value))))
        .filter((value) => Number.isFinite(value)),
    ),
  );
  if (cleaned.length) return cleaned;
  return [Math.max(0, Math.round(safeNumber(fallbackPoints)))];
}

function regItemPointOptions(item: RegItem): number[] {
  return normalizePointOptions(item.options, item.points);
}

function normalizeRegItem(item: any): RegItem {
  const type: RegItemType =
    item?.type === "yesno" || item?.type === "range" || item?.type === "rating"
      ? item.type
      : "points";
  const points = Math.max(0, safeNumber(item?.points));
  const options = type === "points" ? normalizePointOptions(item?.options, points) : undefined;
  return {
    id: String(item?.id || "").trim(),
    label: String(item?.label || "").trim(),
    type,
    points: type === "points" ? (options?.[0] ?? points) : points,
    ...(options ? { options } : {}),
  };
}

function writeCachedRegItems(items: RegItem[]) {
  if (!storageAvailable()) return;
  try {
    window.localStorage.setItem(REG_ITEMS_CACHE_KEY, JSON.stringify(items));
  } catch {
    // تجاهل أخطاء التخزين (مثل وضع التصفح الخاص)
  }
}

const APPS_SCRIPT_URL = String(import.meta.env.VITE_APPS_URL || "");

// عمليات الكتابة في Apps Script (إضافة/حذف طلاب أو تسجيلات) تعيد بناء تقرير
// الحلقة قبل أن تُرسل الرد، لذلك قد تتجاوز 30 ثانية بكثير. نمنحها مهلة أطول
// حتى لا تُظهر رسالة فشل بينما العملية نجحت فعلاً في الشيت.
const SHEET_WRITE_TIMEOUT_MS = 120000;
const SHEET_READ_TIMEOUT_MS = 45000;

// خطأ المهلة: نُميّزه لنعرف أن العملية قد تكون نجحت ويجب التحقق قبل إعلان الفشل.
function isTimeoutError(error: any): boolean {
  return error?.code === "timeout";
}

// ── Helpers ────────────────────────────────────────────────────────────
function firstCircleTrackScore(value: FirstCircleScore): number {
  if (value === "absent" || value === null) return 0;
  return (Number(value) || 0) * 2;
}

// قيمة فارغة لبند — كل نوع يستخدم الحقول المناسبة له.
const emptyRegItemValue = (): RegItemValue => ({
  on: false,
  value: null,
  range: emptySurahRange(),
  absent: false,
  none: false,
  score: null,
  selectedPoints: null,
  manualPoints: null,
});

// النقاط الفعلية لبند «سورة من وإلى»: التقييم المختار، وإلا نقاط البند الرسمية.
function regItemRangeScore(item: RegItem, value?: RegItemValue): number {
  const chosen = value?.score;
  if (typeof chosen === "number" && Number.isFinite(chosen) && chosen >= 0) return chosen;
  return Math.max(0, safeNumber(item.points));
}

// هل يستحق بند «سورة من وإلى» نقاطاً؟ يكفي اكتمال السورة، أو اختيار النقاط مباشرة
// بدون سورة، أو «لا يوجد» في الحفظ.
function regItemRangeHasPoints(value: RegItemValue): boolean {
  if (value.absent) return false;
  return !!value.none || isSurahRangeComplete(value.range) || value.score !== null;
}

// «لا يوجد» في الحفظ: يأخذ الحفظ نفس نقاط المراجعة (لم يسمع في المراجعة = صفر).
function withHifzMirror(items: RegItem[], values: Record<string, RegItemValue>): Record<string, RegItemValue> {
  const hifz = values.hifz;
  if (!hifz?.none) return values;
  const murajaaItem = items.find((item) => item.id === "murajaa");
  const murajaaPoints = murajaaItem ? regItemPoints(murajaaItem, values.murajaa) : 0;
  return { ...values, hifz: { ...hifz, score: murajaaPoints } };
}

// نقاط البند حسب قيمته الحالية.
function regItemPoints(item: RegItem, value?: RegItemValue): number {
  if (!value) return 0;
  if (item.type === "points") {
    if (typeof value.selectedPoints === "number" && Number.isFinite(value.selectedPoints)) {
      return Math.max(0, value.selectedPoints);
    }
    return value.on ? item.points : 0; // توافق مع بيانات قديمة
  }
  if (item.type === "rating") {
    return typeof value.manualPoints === "number" && Number.isFinite(value.manualPoints)
      ? Math.max(0, value.manualPoints)
      : 0;
  }
  if (item.type === "yesno") return value.value === true ? item.points : 0;
  if (item.type === "range") return regItemRangeHasPoints(value) ? regItemRangeScore(item, value) : 0;
  return 0;
}

// هل للبند قيمة مختارة (حتى لو صفر نقطة)؟
function regItemHasData(item: RegItem, value?: RegItemValue): boolean {
  if (!value) return false;
  if (item.type === "points") return value.selectedPoints !== null || value.on;
  if (item.type === "rating") return value.manualPoints !== null;
  if (item.type === "yesno") return value.value !== null;
  if (item.type === "range")
    return (
      value.absent ||
      !!value.none ||
      value.score !== null ||
      value.range.from.surahIndex !== null ||
      value.range.to.surahIndex !== null
    );
  return false;
}

// هل اختار المعلم طرفاً واحداً فقط (من بلا إلى أو العكس)؟ يمنع التسجيل حتى يكتمل.
function regItemHasPartialRange(value?: RegItemValue): boolean {
  if (!value || value.none) return false;
  const from = value.range.from.surahIndex !== null;
  const to = value.range.to.surahIndex !== null;
  return from !== to;
}

// سطر ملخص البند لبطاقة «يُضاف الآن».
function regItemSummaryText(
  item: RegItem,
  value?: RegItemValue,
): { label: string; value: string } | null {
  if (!regItemHasData(item, value)) return null;
  if (item.type === "points") {
    const pts = regItemPoints(item, value);
    return { label: item.label, value: `+${pts}` };
  }
  if (item.type === "rating") {
    const pts = regItemPoints(item, value);
    return { label: item.label, value: `+${pts}` };
  }
  if (item.type === "yesno")
    return value!.value === true
      ? { label: item.label, value: `+${item.points}` }
      : { label: item.label, value: "0" };
  if (value!.absent) return { label: item.label, value: "لم يسمع" };
  if (value!.none) return { label: item.label, value: `لا يوجد +${regItemRangeScore(item, value)}` };
  const label = surahRangeLabel(value!.range);
  return {
    label: item.label,
    value: regItemRangeHasPoints(value!) ? `+${regItemRangeScore(item, value)}` : label || "0",
  };
}

function getRiyadhDateISO(): string {
  // «اليوم الدراسي» يبدأ الساعة 6:00 صباحاً بتوقيت السعودية:
  // قبل 6 صباحاً نحن ما زلنا في أمس الدراسي، فالتسجيل يُحسب لليوم السابق.
  // (نطرح 6 ساعات من الوقت الحالي ثم نقرأ التاريخ بتوقيت السعودية)
  const shifted = new Date(Date.now() - 6 * 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(shifted);

  const year = parts.find((p) => p.type === "year")?.value || "";
  const month = parts.find((p) => p.type === "month")?.value || "";
  const day = parts.find((p) => p.type === "day")?.value || "";

  return `${year}-${month}-${day}`;
}

// ── Sub-components ─────────────────────────────────────────────────────
const OptionBtn: React.FC<{
  active: boolean;
  onClick: () => void;
  accentColor?: string;
  danger?: boolean;
  children: React.ReactNode;
}> = ({ active, onClick, accentColor = "#6366f1", danger = false, children }) => {
  const activeColor = danger ? "#7f1d1d" : accentColor;
  const activeBorder = danger ? "#ef4444" : accentColor;
  return (
    <button
      onClick={onClick}
      className="smooth-btn"
      style={{
        flex: 1,
        padding: "13px 4px",
        borderRadius: 14,
        cursor: "pointer",
        fontSize: 13,
        fontWeight: 800,
        fontFamily: "'Tajawal',sans-serif",
        background: active
          ? `linear-gradient(180deg, ${activeColor}, ${activeColor}cc)`
          : "rgb(var(--fg) / 0.06)",
        color: active ? "#fff" : "rgb(var(--fg) / 0.5)",
        boxShadow: active
          ? `0 4px 16px ${activeBorder}55, inset 0 1px 0 rgba(255,255,255,0.25)`
          : "inset 0 1px 0 rgba(255,255,255,0.04)",
        border: `1.5px solid ${active ? activeBorder : "rgb(var(--fg) / 0.1)"}`,
      }}
    >
      {children}
    </button>
  );
};

// نقطة واحدة = سورة + آية
interface SurahPoint {
  surahIndex: number | null;
  ayah: number | null;
}

// نطاق: من سورة+آية → إلى سورة+آية
interface SurahRange {
  from: SurahPoint;
  to: SurahPoint;
}

const emptySurahPoint = (): SurahPoint => ({ surahIndex: null, ayah: null });
const emptySurahRange = (): SurahRange => ({ from: emptySurahPoint(), to: emptySurahPoint() });

function surahRangeLabel(r: SurahRange): string {
  const fromName = r.from.surahIndex !== null ? SURAHS[r.from.surahIndex].name : null;
  const toName   = r.to.surahIndex   !== null ? SURAHS[r.to.surahIndex].name   : null;
  if (!fromName && !toName) return "";
  if (fromName && toName) {
    // سور كاملة بدون أرقام آيات: «الحاقة» أو «الملك – القلم».
    if (r.from.ayah === null && r.to.ayah === null)
      return r.from.surahIndex === r.to.surahIndex ? fromName : `${fromName} – ${toName}`;
    if (r.from.surahIndex === r.to.surahIndex)
      return `${fromName} (${r.from.ayah ?? "?"} - ${r.to.ayah ?? "?"})`;
    return `${fromName} آية ${r.from.ayah ?? "?"} → ${toName} آية ${r.to.ayah ?? "?"}`;
  }
  return fromName ? `من ${fromName} آية ${r.from.ayah ?? "?"}` : `إلى ${toName} آية ${r.to.ayah ?? "?"}`;
}

function formatSurahPoint(point: SurahPoint): string {
  if (point.surahIndex === null) return "";

  const surah = SURAHS[point.surahIndex];
  if (!surah) return "";

  // إذا اختار السورة فقط بدون رقم آية، نكتب اسم السورة فقط.
  if (point.ayah === null || point.ayah === undefined || String(point.ayah).trim() === "") {
    return surah.name;
  }

  // إذا اختار السورة والآية، نكتب: اسم السورة آية رقم.
  return `${surah.name} آية ${point.ayah}`;
}

function isSurahRangeComplete(range: SurahRange): boolean {
  return (
    range.from.surahIndex !== null &&
    range.to.surahIndex !== null
  );
}

// عكس formatSurahPoint: نقرأ النص المخزَّن في الشيت ونرجعه إلى سورة + آية
// حتى يظهر الاختيار معبّأ عند تعديل تسجيل قديم. وإن كان النص حراً
// (لا يطابق أي سورة) نرجع نقطة فارغة ونُبقي النص الأصلي كما هو.
function parseSurahPoint(text: unknown): SurahPoint {
  const raw = String(text ?? "").trim();
  if (!raw) return emptySurahPoint();

  const ayahMatch = raw.match(/آية\s*(\d+)\s*$/);
  const ayah = ayahMatch ? Number(ayahMatch[1]) : null;
  const namePart = (ayahMatch ? raw.slice(0, raw.length - ayahMatch[0].length) : raw).trim();

  const index = SURAHS.findIndex((surah) => surah.name === namePart);
  if (index < 0) return emptySurahPoint();

  // نضبط رقم الآية داخل حدود السورة حتى لا يُرسل رقم غير صالح.
  const safeAyah = ayah === null ? null : Math.max(1, Math.min(ayah, SURAHS[index].ayahs));
  return { surahIndex: index, ayah: safeAyah };
}

// نافذة اختيار السورة والآية — مشتركة بين التسجيل العادي وشاشة التسجيلات.
function SurahPickerModal({
  open,
  title,
  point,
  accentColor,
  onSelectSurah,
  onAyahChange,
  onClearPoint,
  onClose,
  onConfirm,
  confirmLabel = "✔ تأكيد",
}: {
  open: boolean;
  title: string;
  point: SurahPoint;
  accentColor: string;
  onSelectSurah: (surahIndex: number) => void;
  onAyahChange: (ayah: number | null) => void;
  onClearPoint: () => void;
  onClose: () => void;
  onConfirm?: () => void;
  confirmLabel?: string;
}) {
  const [search, setSearch] = useState("");

  // نبدأ البحث فارغاً في كل مرة تُفتح النافذة.
  useEffect(() => {
    if (open) setSearch("");
  }, [open]);

  if (!open) return null;

  const surah = point.surahIndex !== null ? SURAHS[point.surahIndex] : null;

  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 2000,
      background: "rgba(0,0,0,0.82)",
      display: "flex", alignItems: "flex-end", justifyContent: "center",
    }}>
      <div style={{
        background: "var(--sheet-2)",
        border: "1.5px solid rgb(var(--fg) / 0.12)",
        borderRadius: "24px 24px 0 0",
        width: "100%", maxWidth: 430,
        maxHeight: "85vh", display: "flex", flexDirection: "column",
        padding: "20px 16px calc(30px + env(safe-area-inset-bottom, 0px))",
        fontFamily: "'Tajawal',sans-serif",
      }}>
        <div style={{ color: "var(--text)", fontWeight: 800, fontSize: 15, marginBottom: 12, textAlign: "center" }}>
          {title}
        </div>

        {/* رقم الآية (يظهر بعد اختيار السورة) */}
        {surah && (
          <div style={{ marginBottom: 16 }}>
            <div style={{ color: "rgb(var(--fg) / 0.55)", fontSize: 13, fontWeight: 700, marginBottom: 10, textAlign: "center" }}>
              سورة {surah.name} — أدخل رقم الآية (1 – {surah.ayahs})
            </div>
            <input
              type="number" min={1} max={surah.ayahs}
              value={point.ayah ?? ""}
              inputMode="numeric"
              onChange={(e) => {
                if (e.target.value === "") {
                  onAyahChange(null);
                  return;
                }
                const v = Math.max(1, Math.min(Number(e.target.value), surah.ayahs));
                onAyahChange(v);
              }}
              style={{ ...S.input, marginBottom: 12, fontSize: 20, textAlign: "center", letterSpacing: 2 }}
              placeholder="مثال: 25"
              autoFocus
            />
            <button
              onClick={() => {
                setSearch("");
                onClearPoint();
              }}
              style={{ width: "100%", padding: "11px", borderRadius: 12, border: "1px solid rgb(var(--fg) / 0.15)", background: "rgb(var(--fg) / 0.06)", color: "rgb(var(--fg) / 0.5)", fontFamily: "'Tajawal',sans-serif", fontSize: 13, fontWeight: 700, cursor: "pointer" }}
            >
              ↩️ تغيير السورة
            </button>
          </div>
        )}

        {/* البحث + قائمة السور */}
        {!surah && (
          <>
            <input
              autoFocus
              type="text"
              placeholder="ابحث عن سورة..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ ...S.input, marginBottom: 10, fontSize: 14 }}
            />
            <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 5 }}>
              {PICKER_SURAHS.map((s) =>
                s.name.includes(search) ? (
                  <button key={s.index} onClick={() => { setSearch(""); onSelectSurah(s.index); }} style={{
                    background: "rgb(var(--fg) / 0.06)",
                    border: "1.5px solid rgb(var(--fg) / 0.1)",
                    borderRadius: 10, padding: "10px 14px",
                    color: "var(--text)", fontFamily: "'Tajawal',sans-serif",
                    fontSize: 14, fontWeight: 700, cursor: "pointer",
                    display: "flex", justifyContent: "space-between",
                  }}>
                    <span>{s.index + 1}. {s.name}</span>
                    <span style={{ color: "rgb(var(--fg) / 0.35)", fontSize: 12 }}>{s.ayahs} آية</span>
                  </button>
                ) : null
              )}
            </div>
          </>
        )}

        {/* تأكيد + إلغاء */}
        <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
          <button onClick={onClose}
            style={{ flex: 1, padding: "15px", borderRadius: 14, border: "none",
              background: "rgb(var(--fg) / 0.08)", color: "rgb(var(--fg) / 0.6)",
              fontFamily: "'Tajawal',sans-serif", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>
            إلغاء
          </button>
          {surah && onConfirm && (
            <button
              onClick={onConfirm}
              style={{ flex: 2, padding: "15px", borderRadius: 14, border: "none",
                background: accentColor,
                color: "#fff",
                fontFamily: "'Tajawal',sans-serif", fontSize: 15, fontWeight: 800, cursor: "pointer",
                boxShadow: `0 4px 18px ${accentColor}55`,
                transition: "all 0.2s ease" }}>
              {confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// نوع الـ picker المفتوح: أي بند من نوع «سورة من وإلى» وأي طرف نختار له
type PickerTarget = { itemId: string; side: "from" | "to" } | null;

// ── بند «حفظ» أو «مراجعة» في شاشة التسجيلات ──────────────────────────
// يحمل الاختيار الحالي مع القيم القديمة كما هي في الشيت، حتى لا نُفقد
// نصاً قديماً (غير مطابق لسورة) إذا لم يعدّله المعلم.
interface RegRangeValue {
  range: SurahRange;
  absent: boolean;
  score: number | null;
  legacyFrom: string;
  legacyTo: string;
  legacyScore: string;
  /** هل عدّل المعلم هذا البند في النموذج؟ إن لا، نُرسل القيم القديمة كما هي. */
  touched: boolean;
}

const emptyRegRangeValue = (): RegRangeValue => ({
  range: emptySurahRange(),
  absent: false,
  score: null,
  legacyFrom: "",
  legacyTo: "",
  legacyScore: "",
  touched: false,
});

// نبني حالة البند من صف تسجيل موجود في الشيت.
function regRangeValueFromEntry(from: unknown, to: unknown, score: unknown): RegRangeValue {
  const fromText = String(from ?? "").trim();
  const toText = String(to ?? "").trim();
  const scoreText = String(score ?? "").trim();
  const numericScore = Number(scoreText);
  return {
    range: { from: parseSurahPoint(fromText), to: parseSurahPoint(toText) },
    absent: scoreText === "لم يسمع",
    score: scoreText !== "" && Number.isFinite(numericScore) ? numericScore : null,
    legacyFrom: fromText,
    legacyTo: toText,
    legacyScore: scoreText,
    touched: false,
  };
}

// نحوّل حالة البند إلى أعمدة الحفظ/المراجعة في الشيت (نفس شكل التسجيل العادي).
function serializeRegRange(
  value: RegRangeValue,
  maxPoints: number,
): { from: string | null; to: string | null; score: number | string | null } {
  if (!value.touched) {
    return {
      from: value.legacyFrom || null,
      to: value.legacyTo || null,
      score: value.legacyScore || null,
    };
  }
  if (value.absent) return { from: null, to: null, score: "لم يسمع" };

  const from = formatSurahPoint(value.range.from);
  const to = formatSurahPoint(value.range.to);
  if (!from && !to) return { from: null, to: null, score: null };

  return { from: from || null, to: to || null, score: value.score ?? maxPoints };
}

// محرّر بند «سورة من وإلى» — نفس شكل بند الحفظ/المراجعة في التسجيل العادي.
function SurahRangeField({
  label,
  value,
  accentColor,
  points,
  onChange,
  onOpenPicker,
}: {
  label: string;
  value: RegRangeValue;
  accentColor: string;
  points: number;
  onChange: (updater: (prev: RegRangeValue) => RegRangeValue) => void;
  onOpenPicker: (side: "from" | "to") => void;
}) {
  const hasFrom = value.range.from.surahIndex !== null;
  const hasTo = value.range.to.surahIndex !== null;
  const rangeLabel = surahRangeLabel(value.range);

  // تسجيلات قديمة قد تحمل نصاً حراً لا يطابق أي سورة (مثل «من أول البقرة»)؛
  // نحتفظ به كما هو حتى لا نُفقده، ونعرضه للمعلم حتى يعرف ما هو محفوظ حالياً.
  const legacyMismatch =
    !value.touched &&
    ((!!value.legacyFrom && formatSurahPoint(value.range.from) !== value.legacyFrom) ||
      (!!value.legacyTo && formatSurahPoint(value.range.to) !== value.legacyTo));

  return (
    <div style={{ marginBottom: 12 }}>
      <label style={S.label}>
        📖 {label}
        {value.absent && <span style={S.badge}>لم يسمع</span>}
        {!value.absent && hasFrom && hasTo && (
          <span style={S.badge}>+{value.score ?? points} ✔</span>
        )}
      </label>
      <div
        style={{
          marginBottom: 8,
          background: "rgb(var(--fg) / 0.03)",
          border: "1px solid rgb(var(--fg) / 0.08)",
          borderRadius: 14,
          padding: "10px 12px",
          opacity: value.absent ? 0.45 : 1,
        }}
      >
        {rangeLabel && !value.absent && (
          <div style={{ color: accentColor, fontSize: 12, fontWeight: 700, marginBottom: 8, textAlign: "center" }}>
            {rangeLabel}
          </div>
        )}
        <div style={{ display: "flex", gap: 8 }}>
          <button
            onClick={() => onOpenPicker("from")}
            disabled={value.absent}
            className="smooth-btn"
            style={{
              flex: 1,
              padding: "9px 8px",
              borderRadius: 10,
              cursor: value.absent ? "not-allowed" : "pointer",
              fontFamily: "'Tajawal',sans-serif",
              fontSize: 12,
              fontWeight: 700,
              background: hasFrom ? `${accentColor}25` : "rgb(var(--fg) / 0.06)",
              border: `1.5px solid ${hasFrom ? accentColor : "rgb(var(--fg) / 0.12)"}`,
              color: hasFrom ? "var(--text)" : "rgb(var(--fg) / 0.4)",
            }}
          >
            {hasFrom ? `من: ${formatSurahPoint(value.range.from)}` : "📍 من (سورة + آية)"}
          </button>
          <button
            onClick={() => onOpenPicker("to")}
            disabled={value.absent}
            className="smooth-btn"
            style={{
              flex: 1,
              padding: "9px 8px",
              borderRadius: 10,
              cursor: value.absent ? "not-allowed" : "pointer",
              fontFamily: "'Tajawal',sans-serif",
              fontSize: 12,
              fontWeight: 700,
              background: hasTo ? `${accentColor}25` : "rgb(var(--fg) / 0.06)",
              border: `1.5px solid ${hasTo ? accentColor : "rgb(var(--fg) / 0.12)"}`,
              color: hasTo ? "var(--text)" : "rgb(var(--fg) / 0.4)",
            }}
          >
            {hasTo ? `إلى: ${formatSurahPoint(value.range.to)}` : "🏁 إلى (سورة + آية)"}
          </button>
          {(hasFrom || hasTo || value.absent) && (
            <button
              onClick={() => onChange(() => ({ ...emptyRegRangeValue(), touched: true }))}
              className="smooth-btn"
              style={{ ...S.clearBtn, padding: "8px 10px", fontSize: 11 }}
            >
              ✕
            </button>
          )}
        </div>
        {legacyMismatch && (
          <div style={{ color: "rgb(var(--fg) / 0.4)", fontSize: 10.5, marginTop: 8, textAlign: "center" }}>
            المحفوظ حالياً في الشيت: {value.legacyFrom || "—"} → {value.legacyTo || "—"}
          </div>
        )}
        {hasFrom && hasTo && !value.absent && (
          <div style={{ display: "flex", gap: 6, marginTop: 8, alignItems: "center" }}>
            <span style={{ color: "rgb(var(--fg) / 0.45)", fontSize: 11, fontWeight: 700, whiteSpace: "nowrap" }}>
              النقاط:
            </span>
            {regItemRangePointsOptions(points).map((opt) => {
              const selected = (value.score ?? points) === opt;
              return (
                <button
                  key={opt}
                  type="button"
                  className="smooth-btn"
                  onClick={() => onChange((prev) => ({ ...prev, score: opt, touched: true }))}
                  style={{
                    flex: 1,
                    padding: "8px 4px",
                    borderRadius: 10,
                    cursor: "pointer",
                    fontFamily: "'Tajawal',sans-serif",
                    fontSize: 13,
                    fontWeight: 900,
                    background: selected
                      ? "linear-gradient(180deg,#fbbf24,#d97706)"
                      : "rgb(var(--fg) / 0.07)",
                    color: selected ? "#fff" : "rgb(var(--fg) / 0.55)",
                    border: `1.5px solid ${selected ? "#fbbf24" : "rgb(var(--fg) / 0.14)"}`,
                    boxShadow: selected ? "0 4px 14px rgba(245,158,11,0.4)" : "none",
                  }}
                >
                  {opt}
                </button>
              );
            })}
          </div>
        )}
      </div>
      <OptionBtn
        active={value.absent}
        danger
        accentColor={accentColor}
        onClick={() =>
          onChange((prev) => ({
            ...prev,
            absent: !prev.absent,
            range: emptySurahRange(),
            touched: true,
          }))
        }
      >
        ❌ لم يسمع
      </OptionBtn>
    </div>
  );
}

// ── Main Component ─────────────────────────────────────────────────────
export default function AdminPage() {
  // ── WebSocket state ──────────────────────────────────────────────────
  const [teams, setTeams] = useState<Team[]>([]);
  const [schoolClasses, setSchoolClasses] = useState<SchoolClass[]>([]);
  const rawServerPointsRef = useRef<Record<string, number>>({});
  // يحفظ عمليات الحفظ الجارية في الخلفية لكل (فصل|تاريخ|طالب)
  // حتى تصل كتابات قوقل شيت بالترتيب ولا تتخطى بعضها عند التسجيل المتوازي.
  const pendingSheetSavesRef = useRef<Record<string, Promise<any>>>({});
  const [lastAction, setLastAction] = useState<LastAction | null>(null);

  // ── Form state ───────────────────────────────────────────────────────
  const [studentName, setStudent] = useState<string>("");
  const [selectedTeam, setSelected] = useState<string>("");
  // بنود التسجيل الديناميكية وقيمها في النموذج الحالي.
  const [regItems, setRegItems] = useState<RegItem[]>(DEFAULT_REG_ITEMS);
  const regItemsFingerprintRef = useRef<string>("");
  const [itemValues, setItemValues] = useState<Record<string, RegItemValue>>({});

  // ── مسارات حلقة أولى ───────────────────────────────────────────────
  const [firstCircleTrack, setFirstCircleTrack] = useState<FirstCircleTrack>(null);
  const [firstCircleScoreValue, setFirstCircleScoreValue] = useState<FirstCircleScore>(null);
  const [nuraniaLesson, setNuraniaLesson] = useState<number | null>(null);
  const [lessonPickerOpen, setLessonPickerOpen] = useState(false);
  const [lessonSearch, setLessonSearch] = useState("");
  const [nuraniaFromText, setNuraniaFromText] = useState("");
  const [nuraniaToText, setNuraniaToText] = useState("");
  const [tilawaSurah, setTilawaSurah] = useState<number | null>(null);
  const [tilawaPickerOpen, setTilawaPickerOpen] = useState(false);
  const [tilawaFromAyah, setTilawaFromAyah] = useState("");
  const [tilawaToAyah, setTilawaToAyah] = useState("");

  // ── Surah state ──────────────────────────────────────────────────────
  const [pickerTarget, setPickerTarget] = useState<PickerTarget>(null);
  const [surahSearch, setSurahSearch] = useState("");

  // ── UI state ─────────────────────────────────────────────────────────
  const [sending, setSending] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [toast, setToast] = useState<ToastData | null>(null);
  // عدّاد جلسة التسجيل: عدد المحفوظ في الشيت وعدد ما زال قيد الحفظ بالخلفية.
  const [sheetStats, setSheetStats] = useState<{ saved: number; pending: number }>({ saved: 0, pending: 0 });
  const [quickMode, setQuickMode] = useState(false);
  // التصميم الجديد: تبويب التسجيل/اللوحة، قائمة الإعدادات، الثيم، البحث، ومن سُجّل اليوم.
  const [tab, setTab] = useState<"register" | "board">("register");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">(() => readStoredTheme());
  const [studentSearch, setStudentSearch] = useState("");
  const [doneTodayNames, setDoneTodayNames] = useState<Set<string>>(() => new Set());
  // سجل الحفظ والمراجعة لطلاب الحلقة المختارة (لاقتراح الورد القادم).
  const [wirdHistory, setWirdHistory] = useState<{ teamId: string; students: Record<string, WirdDay[]> } | null>(null);
  const [rosterModalOpen, setRosterModalOpen] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  // يزيد عند إغلاق نافذة التسجيلات حتى تُعاد قراءة «نجوم الأسبوع» بعد أي تعديل.
  const [historyClosedCount, setHistoryClosedCount] = useState(0);
  const [quickPts, setQuickPts] = useState("");
  const [syncSheet, setSyncSheet] = useState(true);
  const [showReset, setShowReset] = useState(false);
  const [resetScope, setResetScope] = useState<"today" | "all">("today");
  const [resetPassword, setResetPassword] = useState("");
  const [resetting, setResetting] = useState(false);
  const [teamStudents, setTeamStudents] = useState<TeamStudents>({});
  const [studentsLoading, setStudentsLoading] = useState(false);
  const [studentsError, setStudentsError] = useState("");
  const [studentsReloadKey, setStudentsReloadKey] = useState(0);
  // ── إعدادات بنود التسجيل ───────────────────────────────────────────
  const [showItemsSettings, setShowItemsSettings] = useState(false);
  const [itemsDraft, setItemsDraft] = useState<RegItem[]>([]);
  const [itemsSaving, setItemsSaving] = useState(false);
  const [itemsPassword, setItemsPassword] = useState("");

  // ── Derived values ───────────────────────────────────────────────────
  // حلقة أولى: المعرّف القديم blue أو الحلقة في الخانة الأولى من الشيت.
  const isFirstCircleTeam = (teamId: string) =>
    teamId === "blue" || schoolClasses.some((c) => c.classId === teamId && Number(c.slot) === 1);
  const isFirstCircle = isFirstCircleTeam(selectedTeam);
  const usesFirstCircleSpecialTrack = ENABLE_FIRST_CIRCLE_TRACKS && isFirstCircle && (firstCircleTrack === "nurania" || firstCircleTrack === "tilawa");
  const specialTrackPoints = firstCircleTrackScore(firstCircleScoreValue);

  const liveTeamById = new Map(teams.map((team) => [team.id, team]));
  const classTeams: Team[] = schoolClasses.map((schoolClass) => {
    const live = liveTeamById.get(schoolClass.classId);
    return {
      id: schoolClass.classId,
      name: schoolClass.className,
      slot: schoolClass.slot,
      version: schoolClass.version,
      color: classColorBySlot(schoolClass.slot, schoolClass.version),
      points: safeNumber(live?.points),
      position: live?.position,
      roundPoints: live?.roundPoints,
    };
  });
  const classById = new Map(schoolClasses.map((schoolClass) => [schoolClass.classId, schoolClass]));
  const getTeamName = (teamId: string, fallback = "") =>
    classById.get(teamId)?.className || LEGACY_TEAM_NAMES[teamId] || fallback || teamId;
  const visibleClassTeams = classTeams;
  const accentColor = classTeams.find((t) => t.id === selectedTeam)?.color || "#6366f1";
  // نعرض كل الحلقات مرتبة حسب النقاط.
  const ranked = [...classTeams].sort((a, b) => getTeamLocationPoints(b) - getTeamLocationPoints(a));

  // بنود «سورة من وإلى»: يمنع التسجيل إذا اختار طرفاً واحداً فقط.
  const incompleteRangeItems = regItems.filter(
    (item) => item.type === "range" && regItemHasPartialRange(itemValues[item.id]),
  );
  const requiredRangesComplete = incompleteRangeItems.length === 0;

  const firstTrackDetailsComplete =
    !ENABLE_FIRST_CIRCLE_TRACKS ||
    !isFirstCircle ||
    firstCircleTrack === "hifz-review" ||
    firstCircleScoreValue === "absent" ||
    (firstCircleTrack === "nurania" &&
      nuraniaLesson !== null &&
      nuraniaFromText.trim() !== "" &&
      nuraniaToText.trim() !== "") ||
    (firstCircleTrack === "tilawa" &&
      tilawaSurah !== null &&
      tilawaFromAyah.trim() !== "" &&
      tilawaToAyah.trim() !== "");

  // «لا يوجد» في الحفظ يأخذ نقاط المراجعة، فنحسب كل النقاط من هذه القيم.
  const effectiveItemValues = withHifzMirror(regItems, itemValues);

  const dynamicPreview = regItems.reduce(
    (sum, item) => sum + regItemPoints(item, effectiveItemValues[item.id]),
    0,
  );
  // الحضور تلقائي (+10) لأي تسجيل؛ وبعدها تُضاف نقاط البنود الثابتة.
  // للمسارات الخاصة (نورانية/تلاوة) تُحسب نقاط البند من التقييم.
  const preview = ATTENDANCE_POINTS + (usesFirstCircleSpecialTrack
    ? specialTrackPoints +
      regItems
        .filter((item) => item.type !== "range")
        .reduce((sum, item) => sum + regItemPoints(item, effectiveItemValues[item.id]), 0)
    : dynamicPreview);

  const hasRegistrationData = usesFirstCircleSpecialTrack
    ? firstCircleScoreValue !== null || regItems.some((item) => regItemHasData(item, itemValues[item.id]))
    : regItems.some((item) => regItemHasData(item, itemValues[item.id]));

  const canSubmit =
    !!studentName &&
    !!selectedTeam &&
    (!ENABLE_FIRST_CIRCLE_TRACKS || !isFirstCircle || firstCircleTrack !== null) &&
    hasRegistrationData &&
    firstTrackDetailsComplete &&
    requiredRangesComplete &&
    !sending;
  // التسجيل السريع: نقاط للحلقة كمجموعة، بدون اختيار طالب.
  const quickPtsValue = Number.parseInt(quickPts, 10);
  const canQuick = !!selectedTeam && Number.isFinite(quickPtsValue) && quickPtsValue !== 0 && !sending;

  // ── Effects ──────────────────────────────────────────────────────────
  useEffect(() => {
    document.body.className = "admin-page";
    return () => { document.body.className = ""; };
  }, []);

  // ملاحظة مهمة:
  // أوقفنا استدعاء dailyMaintenance عند فتح الصفحة لأنه كان يلمس أوراق الأسماء
  // وقد يسبب اختفاء/تأخر انتقال أسماء الطلاب من Google Sheets إلى AdminPage.

  useEffect(() => {
    let active = true;
    let retryTimer: number | undefined;

    if (!APPS_SCRIPT_URL.includes("script.google.com")) {
      setTeamStudents({});
      setStudentsError("رابط Apps Script غير مضبوط في VITE_APPS_URL");
      return () => { active = false; };
    }

    // نعرض فوراً آخر نسخة ناجحة من الفصول (من الكاش) حتى لا ينتظر المعلم،
    // ثم نحدّث من Google Sheets في الخلفية.
    const cachedClasses = readCachedClasses();
    if (cachedClasses.length) {
      setSchoolClasses(cachedClasses);
      const cachedStudents: TeamStudents = {};
      cachedClasses.forEach((schoolClass) => {
        cachedStudents[schoolClass.classId] = schoolClass.students.map((name) => ({
          name,
          track: null,
          trackLabel: "",
        }));
      });
      setTeamStudents(cachedStudents);
    }

    // بنود التسجيل ثابتة الآن (الحفظ، المراجعة، الاستماع، إحضار الحقيبة)
    // ولا تُقرأ من إعدادات الإدارة، مع الحضور التلقائي +10 عند كل تسجيل.
    setRegItems(FIXED_REG_ITEMS.map((item) => ({ ...item })));

    const applyClasses = (classes: SchoolClass[]) => {
      setSchoolClasses(classes);
      writeCachedClasses(classes);
      wsClient.syncClasses(
        classes.map((schoolClass) => ({
          ...schoolClass,
          color: classColorBySlot(schoolClass.slot, schoolClass.version),
        })),
      );
      const studentsByClass: TeamStudents = {};
      classes.forEach((schoolClass) => {
        studentsByClass[schoolClass.classId] = schoolClass.students.map((name) => ({
          name,
          track: null,
          trackLabel: "",
        }));
      });
      setTeamStudents(studentsByClass);
      setStudentsError("");
    };

    const tryLoad = (): Promise<boolean> =>
      loadClassesFromSheets(APPS_SCRIPT_URL)
        .then((classes) => {
          applyClasses(classes);
          return true;
        })
        .catch((err: Error) => {
          if (active) {
            setStudentsError(err.message || "تعذر تحميل الفصول والطلاب");
          }
          return false;
        });

    setStudentsLoading(true);
    setStudentsError("");

    tryLoad().then((ok) => {
      if (!active) return;
      if (ok) {
        setStudentsLoading(false);
        return;
      }
      // فشلت المحاولة الأولى → محاولة ثانية تلقائية بعد ثانيتين
      // حتى لا يضطر المعلم للضغط على زر 🔄 الفصول يدوياً.
      retryTimer = window.setTimeout(() => {
        if (!active) return;
        setStudentsLoading(true);
        tryLoad().finally(() => {
          if (!active) return;
          setStudentsLoading(false);
        });
      }, 2000);
    });

    return () => {
      active = false;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [studentsReloadKey]);

  useEffect(() => {
    const refreshOnFocus = () => setStudentsReloadKey((value) => value + 1);
    window.addEventListener("focus", refreshOnFocus);
    return () => window.removeEventListener("focus", refreshOnFocus);
  }, []);


  // @ts-ignore
  useEffect(() => {
    const unsub = wsClient.subscribe((state: any) => {
      const incomingTeams = (state.teams || []) as Team[];
      rawServerPointsRef.current = Object.fromEntries(
        incomingTeams.map((team) => [team.id, safeNumber(team.points)]),
      );
      setTeams((previousTeams) =>
        mergeTeamsWithPersistentScores(incomingTeams, previousTeams),
      );
      setLastAction(state.lastAction || null);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // من سُجّل اليوم في الحلقة المختارة (الغياب التلقائي لا يُعد تسجيلاً).
  useEffect(() => {
    if (!selectedTeam || !APPS_SCRIPT_URL.includes("script.google.com")) return;
    let active = true;
    callAppsScriptJsonp(APPS_SCRIPT_URL, "getEntries", { teamId: selectedTeam, date: getRiyadhDateISO() }, SHEET_READ_TIMEOUT_MS)
      .then((result: { status?: string; entries?: HistoryEntry[] }) => {
        if (!active || result?.status === "error") return;
        const entries: HistoryEntry[] = Array.isArray(result?.entries) ? result.entries : [];
        const doneNames = new Set(
          entries
            .filter((e) => String(e.hudur || "").trim() !== "غائب")
            .map((e) => normalizeStudentName(e.studentName)),
        );
        setDoneTodayNames(doneNames);

        // بونص الحضور الكامل: كل طلاب الحلقة سُجّلوا اليوم.
        const roster = teamStudents[selectedTeam] || [];
        if (roster.length && roster.every((st) => doneNames.has(normalizeStudentName(st.name)))) {
          const today = getRiyadhDateISO();
          wsClient.claimFullAttendanceBonus(selectedTeam, today);
          if (markFullAttendanceCelebrated(selectedTeam, today)) {
            setToast({ msg: `🎉 حضور كامل! +${FULL_ATTENDANCE_BONUS} نقطة لسفينة الحلقة`, ok: true });
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [selectedTeam, sheetStats.saved, teamStudents]);

  // سجل الورد: من الشيت، مع نسخة محفوظة على الجهاز تظهر فوراً.
  useEffect(() => {
    if (!selectedTeam || !APPS_SCRIPT_URL.includes("script.google.com")) return;
    let active = true;
    callAppsScriptJsonp(APPS_SCRIPT_URL, "getWirdHistory", { teamId: selectedTeam, limit: "10" }, SHEET_READ_TIMEOUT_MS)
      .then((result: { status?: string; students?: Record<string, WirdHistoryRecord[]> }) => {
        if (!active || result?.status !== "ok" || !result.students) return;
        const students = toWirdStudents(result.students);
        writeCachedWird(selectedTeam, students);
        setWirdHistory({ teamId: selectedTeam, students });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [selectedTeam, sheetStats.saved]);

  // Reset student name and the special First Circle path when team changes.
  useEffect(() => {
    setStudent("");
    setFirstCircleTrack(null);
    setFirstCircleScoreValue(null);
    setNuraniaLesson(null);
    setLessonPickerOpen(false);
    setLessonSearch("");
    setNuraniaFromText("");
    setNuraniaToText("");
    setTilawaSurah(null);
    setTilawaPickerOpen(false);
    setTilawaFromAyah("");
    setTilawaToAyah("");
    setItemValues({});
  }, [selectedTeam]);

  // ── Helpers ──────────────────────────────────────────────────────────
  const showToast = (msg: string, ok = true) => setToast({ msg, ok });

  // ── إعدادات بنود التسجيل (تتزامن على كل أجهزة المعلمين) ────────────
  const addItemDraft = () =>
    setItemsDraft((prev) => [
      ...prev,
      { id: `reg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, label: "", type: "points", points: 10, options: [10] },
    ]);
  const updateItemDraft = (index: number, patch: Partial<RegItem>) =>
    setItemsDraft((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const updatePointOptionDraft = (itemIndex: number, optionIndex: number, nextValue: number) =>
    setItemsDraft((prev) =>
      prev.map((item, i) => {
        if (i !== itemIndex) return item;
        const options = [...regItemPointOptions(item)];
        options[optionIndex] = Math.max(0, Math.round(safeNumber(nextValue)));
        return { ...item, options, points: options[0] ?? 0 };
      }),
    );
  const addPointOptionDraft = (itemIndex: number) =>
    setItemsDraft((prev) =>
      prev.map((item, i) => {
        if (i !== itemIndex) return item;
        const options = [...regItemPointOptions(item)];
        const last = options[options.length - 1] ?? 0;
        options.push(last + 10);
        return { ...item, options, points: options[0] ?? 0 };
      }),
    );
  const removePointOptionDraft = (itemIndex: number, optionIndex: number) =>
    setItemsDraft((prev) =>
      prev.map((item, i) => {
        if (i !== itemIndex) return item;
        const options = regItemPointOptions(item).filter((_, idx) => idx !== optionIndex);
        const safeOptions = options.length ? options : [0];
        return { ...item, options: safeOptions, points: safeOptions[0] ?? 0 };
      }),
    );
  const moveItemDraft = (index: number, delta: number) =>
    setItemsDraft((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      return next;
    });
  const removeItemDraft = (index: number) =>
    setItemsDraft((prev) => prev.filter((_, i) => i !== index));
  const resetItemsDraft = () =>
    setItemsDraft(DEFAULT_REG_ITEMS.map((item) => ({ ...item })));

  const saveItemsDraft = async () => {
    if (itemsSaving) return;
    const clean = itemsDraft
      .filter((item) => item.label.trim() !== "")
      .map((item) => normalizeRegItem(item));
    if (clean.length === 0) {
      showToast("❌ أضف بنداً واحداً على الأقل واكتب اسمه", false);
      return;
    }
    const invalidPointsItem = clean.find(
      (item) => item.type === "points" && regItemPointOptions(item).length === 0,
    );
    if (invalidPointsItem) {
      showToast(`❌ بند ${invalidPointsItem.label}: أضف خيار نقاط واحداً على الأقل`, false);
      return;
    }
    if (new Set(clean.map((item) => item.id)).size !== clean.length) {
      showToast("❌ يوجد بندان بنفس المعرف — أزل أحدهما", false);
      return;
    }
    // الحفظ محمي بكلمة مرور الإدارة حتى لا يغيّر أي معلم البنود عن غير قصد.
    if (!itemsPassword.trim()) {
      showToast("🔒 أدخل كلمة مرور الإدارة لحفظ البنود", false);
      return;
    }
    setItemsSaving(true);
    try {
      const result = await callAppsScriptJsonp(APPS_SCRIPT_URL, "saveRegItems", {
        payload: JSON.stringify(clean),
        password: itemsPassword.trim(),
      }, 30000);
      if (result?.status === "error") {
        throw new Error(result.message || "تعذر حفظ البنود");
      }
      const saved: RegItem[] = Array.isArray(result?.items)
        ? result.items.map(normalizeRegItem).filter((item: RegItem) => item.label.trim() !== "")
        : clean;
      regItemsFingerprintRef.current = JSON.stringify(saved);
      setRegItems(saved);
      writeCachedRegItems(saved);
      setItemsDraft(saved.map((item) => ({ ...item })));
      setShowItemsSettings(false);
      setItemsPassword("");
      setItemValues({});
      showToast("✅ تم حفظ البنود وتحديثها عند الجميع");
    } catch (err: any) {
      showToast("❌ " + (err?.message ?? "تعذر حفظ البنود"), false);
    } finally {
      setItemsSaving(false);
    }
  };


  // ⚠️ تمت إزالة دالة "ensureServerPointsSynced" التي كانت موجودة هنا سابقاً.
  // كانت تستدعي wsClient.adjustPoints(teamId, difference) قبل كل إرسال نقاط،
  // وهذا كان يسبب تصفير roundPoints بالخطأ: لو اختلفت نقاط العميل المحلية
  // (teams) عن آخر نقطة معروفة من السيرفر — حتى بسبب تأخر طبيعي بالشبكة —
  // كانت ترسل فرق سالب كبير إلى adjustPoints، والذي يُعدّل roundPoints أيضاً
  // (انظر server.ts: case "adjustPoints")، فيصفّر تقدم الجولة قبل تحريك السفن.
  // السيرفر يضيف النقاط تراكمياً بشكل صحيح من نفسه عبر applyAddPoints، فلا
  // حاجة لأي "مزامنة" يدوية من العميل.

  const resetForm = () => {
    // بعد التسجيل نرجع الشاشة لاختيار الفصل من جديد
    // ونمسح الطالب والبيانات المختارة حتى يبدأ المعلم تسجيلاً جديداً بسرعة.
    setSelected("");
    setStudent("");
    setItemValues({});
    setFirstCircleTrack(null);
    setFirstCircleScoreValue(null);
    setNuraniaLesson(null);
    setLessonPickerOpen(false);
    setLessonSearch("");
    setNuraniaFromText("");
    setNuraniaToText("");
    setTilawaSurah(null);
    setTilawaPickerOpen(false);
    setTilawaFromAyah("");
    setTilawaToAyah("");
    setSurahSearch("");
    setQuickPts("");
  };

  // ── Google Sheets sync ───────────────────────────────────────────────
  const buildRegistrationPayload = (): RegistrationPayload => {
    const totalPoints = preview;

    if (isFirstCircle && firstCircleTrack === "nurania") {
      const lessonLabel = nuraniaLesson !== null ? NURANIA_LESSONS[nuraniaLesson] : "";
      const fromText = nuraniaFromText.trim();
      const toText = nuraniaToText.trim();
      return {
        studentName: studentName.trim(),
        teamId: selectedTeam,
        teamName: getTeamName(selectedTeam),
        date: getRiyadhDateISO(),
        hudur: true,
        hifzFrom: firstCircleScoreValue === "absent"
          ? null
          : `${lessonLabel} — من: ${fromText}`,
        hifzTo: firstCircleScoreValue === "absent" ? null : `إلى: ${toText}`,
        hifzScore: firstCircleScoreValue === "absent" ? "لم يسمع" : specialTrackPoints,
        muraFrom: null,
        muraTo: null,
        muraScore: null,
        haqiba: effectiveItemValues.haqiba?.value === true ? "نعم" : "لا",
        istima: effectiveItemValues.istima?.value === true ? "نعم" : "لا",
        totalPoints,
        notes: "مسار: القاعدة النورانية",
      };
    }

    if (isFirstCircle && firstCircleTrack === "tilawa") {
      const surahName = tilawaSurah !== null ? SURAHS[tilawaSurah]?.name || "" : "";
      return {
        studentName: studentName.trim(),
        teamId: selectedTeam,
        teamName: getTeamName(selectedTeam),
        date: getRiyadhDateISO(),
        hudur: true,
        hifzFrom: firstCircleScoreValue === "absent"
          ? null
          : `${surahName} — من آية ${tilawaFromAyah.trim()}`,
        hifzTo: firstCircleScoreValue === "absent"
          ? null
          : `${surahName} — إلى آية ${tilawaToAyah.trim()}`,
        hifzScore: firstCircleScoreValue === "absent" ? "لم يسمع" : specialTrackPoints,
        muraFrom: null,
        muraTo: null,
        muraScore: null,
        haqiba: effectiveItemValues.haqiba?.value === true ? "نعم" : "لا",
        istima: effectiveItemValues.istima?.value === true ? "نعم" : "لا",
        totalPoints,
        notes: "مسار: التلاوة",
      };
    }

    // المسار القياسي: البنود الثابتة تُترجم إلى أعمدة البيانات الرسمية
    // (الحفظ / المراجعة / الاستماع / إحضار الحقيبة) حتى تظهر مباشرة في تقرير الحلقة.
    const valueOf = (id: string) => effectiveItemValues[id] ?? emptyRegItemValue();
    const hifzItem = regItems.find((item) => item.id === "hifz");
    const murajaaItem = regItems.find((item) => item.id === "murajaa");
    const hifzValue = valueOf("hifz");
    const murajaaValue = valueOf("murajaa");
    const hifzFilled = !!hifzItem && regItemHasData(hifzItem, hifzValue);
    const murajaaFilled = !!murajaaItem && regItemHasData(murajaaItem, murajaaValue);
    // بند نعم/لا: "نعم" إذا اختارها المعلم، وإلا "لا".
    const yesNoText = (id: string) => (valueOf(id).value === true ? "نعم" : "لا");

    return {
      studentName: studentName.trim(),
      teamId: selectedTeam,
      teamName: getTeamName(selectedTeam),
      date: getRiyadhDateISO(),
      // الحضور تلقائي: أي تسجيل من المعلم يعني الطالب حاضراً (+10).
      hudur: true,
      // «لا يوجد» تُكتب كما هي في التقرير، وتقارير أولياء الأمور تعرضها مرة واحدة.
      hifzFrom: hifzValue.none ? "لا يوجد" : hifzFilled ? formatSurahPoint(hifzValue.range.from) : null,
      hifzTo: hifzValue.none ? "لا يوجد" : hifzFilled ? formatSurahPoint(hifzValue.range.to) : null,
      hifzScore: hifzFilled
        ? (hifzValue.absent ? "لم يسمع" : regItemRangeScore(hifzItem as RegItem, hifzValue))
        : null,
      // «لم يسمع» تحفظ السورة المقررة إن اختارها المعلم، مع صفر نقاط.
      muraFrom: murajaaFilled ? formatSurahPoint(murajaaValue.range.from) : null,
      muraTo: murajaaFilled ? formatSurahPoint(murajaaValue.range.to) : null,
      muraScore: murajaaFilled
        ? (murajaaValue.absent ? "لم يسمع" : regItemRangeScore(murajaaItem as RegItem, murajaaValue))
        : null,
      haqiba: yesNoText("haqiba"),
      istima: yesNoText("istima"),
      totalPoints,
      notes: "",
    };
  };

  const saveRegistrationToSheets = async (
    payload: RegistrationPayload,
    mode: "create" | "merge" | "replace" = "merge",
  ): Promise<any> => {
    if (!syncSheet || !APPS_SCRIPT_URL.includes("script.google.com")) {
      return {
        status: "local-only",
        existed: false,
        oldTotal: 0,
        newTotal: payload.totalPoints,
        delta: payload.totalPoints,
      };
    }

    // محاولة واحدة إضافية تلقائية عند أي فشل (شبكة أو مهلة أو خطأ عابر)
    // قبل إرجاع نقاط السباق، حتى لا يخسر المعلم التسجيل بسبب خطأ مؤقت.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const result = await callAppsScriptJsonp(APPS_SCRIPT_URL, "saveEntry", {
          mode,
          payload: JSON.stringify(payload),
        }, 30000);

        if (result?.status === "error") {
          throw new Error(result.message || "تعذر حفظ التسجيل في Google Sheets");
        }

        // Code.gs الآن يزامن تقرير الحلقة فوراً داخل saveEntry،
        // لذلك لا نرسل طلبات تحديث طابور إضافية حتى لا تتراكم وتسبب تأخيراً.
        return result;
      } catch (err) {
        if (attempt === 1) {
          await new Promise((resolve) => setTimeout(resolve, 800));
          continue;
        }
        throw err;
      }
    }
  };


  // ── WebSocket helpers ────────────────────────────────────────────────
  const recordLastAction = (
    team: Team,
    pts: number,
    name: string,
  ) => {
    // Store last action via wsClient so it persists to the server state
    const action: LastAction = {
      teamId:      team.id,
      teamName:    getTeamName(team.id, team.name || team.id),
      teamColor:   team.color,
      points:      pts,
      version:     team.version,
      studentName: name,
      createdAt:   Date.now(),
    };
    // نرسل نسخة محلية أيضاً حتى تظهر في DisplayPage حتى لو لم يبث السيرفر lastAction.
    publishLocalDisplayEvent(action);

    // wsClient.setLastAction is called if the method exists; otherwise we
    // keep local state as fallback (server may broadcast it back via subscribe)
    if (typeof (wsClient as any).setLastAction === "function") {
      (wsClient as any).setLastAction(action);
    } else {
      setLastAction(action);
    }
  };


  // ── Submit (full system) ─────────────────────────────────────────────
  const handleSubmit = async () => {
    if (ENABLE_FIRST_CIRCLE_TRACKS && isFirstCircle && !firstCircleTrack) {
      showToast("❌ مسار الطالب غير محدد. حدده من العمود B في شيت حلقة أولى ثم حدّث قائمة الطلاب.", false);
      return;
    }

    if (
      isFirstCircle &&
      firstCircleTrack === "nurania" &&
      firstCircleScoreValue !== "absent" &&
      (nuraniaLesson === null || nuraniaFromText.trim() === "" || nuraniaToText.trim() === "")
    ) {
      showToast("❌ اختر درس القاعدة النورانية واكتب من وإلى، أو اختر «لم يسمع».", false);
      return;
    }

    if (isFirstCircle && firstCircleTrack === "tilawa" && firstCircleScoreValue !== "absent") {
      const fromAyah = Number(tilawaFromAyah);
      const toAyah = Number(tilawaToAyah);
      const maxAyahs = tilawaSurah !== null ? SURAHS[tilawaSurah]?.ayahs || 0 : 0;

      if (tilawaSurah === null || !Number.isInteger(fromAyah) || !Number.isInteger(toAyah)) {
        showToast("❌ اختر سورة التلاوة واكتب رقم آية من وإلى، أو اختر «لم يسمع».", false);
        return;
      }
      if (fromAyah < 1 || toAyah < 1 || fromAyah > maxAyahs || toAyah > maxAyahs) {
        showToast(`❌ أرقام الآيات يجب أن تكون بين 1 و${maxAyahs}.`, false);
        return;
      }
      if (fromAyah > toAyah) {
        showToast("❌ رقم آية «من» يجب ألا يكون أكبر من رقم آية «إلى».", false);
        return;
      }
    }

    if (incompleteRangeItems.length > 0) {
      const names = incompleteRangeItems.map((item) => item.label).join(" و");
      showToast(`❌ أكمل «من» و«إلى» في ${names}، أو اختر «لم يسمع».`, false);
      return;
    }

    if (!canSubmit) return;

    setSending(true);
    const team = classTeams.find((t) => t.id === selectedTeam)!;
    let payload: RegistrationPayload | null = null;
    let teamName = "";

    try {
      payload = buildRegistrationPayload();
      const savedPayload = payload;
      teamName = getTeamName(savedPayload.teamId, savedPayload.teamName || savedPayload.teamId);
      const registrationPoints = Math.max(0, safeNumber(savedPayload.totalPoints));

      // 1) السباق فوراً: السفينة تتحرك لحظياً بدون انتظار قوقل شيت.
      //    التسجيل المتكرر مسموح: كل تسجيل يضيف كامل نقاطه للسباق،
      //    بينما يحتفظ قوقل شيت بأحدث حالة للطالب في اليوم.
      wsClient.addPointsToTeam(
        savedPayload.teamId,
        registrationPoints,
        savedPayload.studentName,
        teamName,
        team.version,
      );
      recordLastAction(team, registrationPoints, savedPayload.studentName);

      // 2) رسالة النجاح فوراً وإعادة فتح النموذج — المعلم لا ينتظر قوقل شيت إطلاقاً.
      const parts: string[] = [];
      if (usesFirstCircleSpecialTrack) {
        parts.push(firstCircleTrack === "nurania" ? "نورانية" : "تلاوة");
      } else {
        regItems.forEach((item) => {
          const v = effectiveItemValues[item.id];
          if (!v) return;
          if (item.type === "points" && regItemHasData(item, v)) parts.push(`${item.label} +${regItemPoints(item, v)}`);
          else if (item.type === "rating" && v.manualPoints !== null) parts.push(`${item.label} +${regItemPoints(item, v)}`);
          else if (item.type === "yesno" && v.value === true) parts.push(`${item.label} ✔`);
          else if (item.type === "range" && v.absent) parts.push(`${item.label}: لم يسمع`);
          else if (item.type === "range" && v.none) parts.push(`${item.label}: لا يوجد +${regItemRangeScore(item, v)}`);
          else if (item.type === "range" && regItemRangeHasPoints(v)) parts.push(`${item.label} +${regItemRangeScore(item, v)}`);
        });
      }

      const tomorrowText = wirdTomorrowHifz ? ` · ورد الغد: ${wirdLabel(wirdTomorrowHifz)}` : "";
      showToast(`✅ ${savedPayload.studentName} — ${parts.join(" | ")} (+${registrationPoints})${tomorrowText}`);
      resetForm();
      setSending(false);

      // 3) حفظ قوقل شيت في الخلفية: يبدأ فوراً ولا يعلّق الزر.
      //    لو فشل الحفظ نهائياً (بعد إعادة المحاولة داخل saveRegistrationToSheets)
      //    نرجع نقاط هذا التسجيل فقط من السباق تلقائياً.
      const saveKey = `${savedPayload.teamId}|${savedPayload.date}|${savedPayload.studentName}`;
      const previousSave = pendingSheetSavesRef.current[saveKey];
      const thisSave = (async () => {
        // ننتظر أي حفظ سابق لنفس الطالب/اليوم حتى تصل الكتابات بالترتيب.
        if (previousSave) {
          try { await previousSave; } catch { /* فشل سابق تمت معالجته */ }
        }
        return saveRegistrationToSheets(savedPayload, "replace");
      })();
      pendingSheetSavesRef.current[saveKey] = thisSave;

      setSheetStats((s) => ({ ...s, pending: s.pending + 1 }));

      thisSave
        .then((result: any) => {
          const savedToSheet = result?.status !== "local-only";
          setSheetStats((s) => ({
            saved: s.saved + (savedToSheet ? 1 : 0),
            pending: Math.max(0, s.pending - 1),
          }));
        })
        .catch((err: any) => {
          setSheetStats((s) => ({ ...s, pending: Math.max(0, s.pending - 1) }));
          wsClient.addPointsToTeam(
            savedPayload.teamId,
            -Math.max(0, safeNumber(savedPayload.totalPoints)),
            "",
            teamName,
            team.version,
          );
          if (typeof (wsClient as any).setLastAction === "function") {
            (wsClient as any).setLastAction(null);
          } else {
            setLastAction(null);
          }
          showToast("❌ " + (err?.message ?? "خطأ") + " — تم إرجاع نقاط السباق", false);
        })
        .finally(() => {
          if (pendingSheetSavesRef.current[saveKey] === thisSave) {
            delete pendingSheetSavesRef.current[saveKey];
          }
        });

      return;
    } catch (e: any) {
      // خطأ قبل بدء أي إجراء (مثل بناء البيانات) — لم تُضف أي نقاط بعد.
      showToast("❌ " + (e?.message ?? "خطأ"), false);
      setSending(false);
    }
  };

  // ── Quick add ────────────────────────────────────────────────────────
  const handleQuick = async () => {
    if (!canQuick) return;
    setSending(true);
    const pts = quickPtsValue;
    const team = classTeams.find((t) => t.id === selectedTeam)!;
    const teamName = getTeamName(selectedTeam);
    try {
      // النقاط تُضاف لمجموع الحلقة على السيرفر مباشرة ولا تُوزّع على الطلاب.
      wsClient.addPointsToTeam(selectedTeam, pts, QUICK_TEAM_LABEL, teamName, team.version);
      recordLastAction(team, pts, QUICK_TEAM_LABEL);
      showToast(`✅ ${pts > 0 ? "+" : ""}${pts} نقطة لـ ${teamName}`);
      // نُبقي الحلقة مختارة لإضافة نقاط أخرى بسرعة.
      setQuickPts("");
    } catch (e: any) {
      showToast("❌ " + (e?.message ?? "خطأ"), false);
    }
    setSending(false);
  };

  // ── Undo ─────────────────────────────────────────────────────────────
  const handleUndo = async () => {
    if (!lastAction || undoing) return;
    setUndoing(true);
    try {
      const undoDelta = Number((lastAction as any).deltaPoints ?? lastAction.points) || 0;
      wsClient.addPointsToTeam(
        lastAction.teamId,
        -undoDelta,
        "",
        lastAction.teamName,
        lastAction.version,
      );

      if (typeof (wsClient as any).setLastAction === "function") {
        (wsClient as any).setLastAction(null);
      } else {
        setLastAction(null);
      }

      showToast(`↩️ تم التراجع: ${lastAction.points > 0 ? "−" + lastAction.points : "+" + Math.abs(lastAction.points)} من ${lastAction.teamName}`);
    } catch (e: any) {
      showToast("❌ " + (e?.message ?? "خطأ"), false);
    }
    setUndoing(false);
  };

  // ── Reset data ───────────────────────────────────────────────────────
  const applyRemovedTodayPointsToGame = (removedPointsByTeam?: Record<string, number>) => {
    const removed = removedPointsByTeam || {};
    const entries = schoolClasses
      .map((schoolClass) => [schoolClass.classId, Math.max(0, safeNumber(removed[schoolClass.classId]))] as const)
      .filter(([, pts]) => pts > 0);

    if (!entries.length) return;

    setTeams((previousTeams) => {
      const nextTeams = previousTeams.map((team) => {
        const removedPts = Math.max(0, safeNumber(removed[team.id]));
        if (!removedPts) return team;
        return { ...team, points: Math.max(0, safeNumber(team.points) - removedPts) };
      });
      writeStoredScoresFromTeams(nextTeams);
      return nextTeams;
    });

    entries.forEach(([teamId, pts]) => {
      try {
        wsClient.addPointsToTeam(
          teamId,
          -pts,
          "",
          getTeamName(teamId),
        );
      } catch (err) {
        console.warn("Today reset point rollback failed:", teamId, err);
      }
    });
  };

  const handleReset = async () => {
    const password = resetPassword.trim();

    if (!password) {
      showToast("❌ أدخل كلمة مرور التصفير", false);
      return;
    }

    setResetting(true);
    try {
      if (!APPS_SCRIPT_URL.includes("script.google.com")) {
        throw new Error("رابط Apps Script غير مضبوط");
      }

      const action = resetScope === "today" ? "clearToday" : "clearAll";
      const clearResult = await callAppsScriptJsonp(APPS_SCRIPT_URL, action, {
        password,
      }, 45000);

      if (resetScope === "today") {
        if (clearResult?.status !== "clearedToday") {
          throw new Error(clearResult?.message || "تعذر تصفير بيانات اليوم");
        }

        applyRemovedTodayPointsToGame(clearResult.removedPointsByTeam || {});

        if (typeof (wsClient as any).setLastAction === "function") {
          (wsClient as any).setLastAction(null);
        } else {
          setLastAction(null);
        }

        setShowReset(false);
        setResetPassword("");
        setStudentsReloadKey((v) => v + 1);
        showToast(
          `✅ تم تصفير بيانات اليوم (${clearResult.deletedRows || 0} سجل)`,
        );
        return;
      }

      if (clearResult?.status !== "cleared") {
        throw new Error(clearResult?.message || "كلمة مرور التصفير غير صحيحة");
      }

      const teamsSnapshot = [...teams];
      markScoreReset();
      rawServerPointsRef.current = {};
      setTeams((previousTeams) => {
        const resetTeams = previousTeams.map((team) => ({ ...team, points: 0 }));
        writeStoredScoresFromTeams(resetTeams);
        return resetTeams;
      });

      if (typeof (wsClient as any).resetGame === "function") {
        (wsClient as any).resetGame();
      } else {
        teamsSnapshot.forEach((team) => {
          const deficit = -safeNumber(team.points);
          if (deficit !== 0) {
            wsClient.addPointsToTeam(team.id, deficit, "", getTeamName(team.id, team.name || team.id));
          }
        });
      }

      if (typeof (wsClient as any).setLastAction === "function") {
        (wsClient as any).setLastAction(null);
      } else {
        setLastAction(null);
      }

      setShowReset(false);
      setResetPassword("");
      showToast("✅ تم تصفير جميع الأيام بنجاح");
    } catch (e: any) {
      showToast("❌ " + (e?.message ?? "خطأ"), false);
    } finally {
      setResetting(false);
    }
  };

  // ── الورد المقترح (الحفظ والمراجعة) ─────────────────────────────────────
  // الحلقة الأولى مستثناة. «اليوم» يُحسب من الأيام السابقة فقط، حتى لو عُدّل تسجيل اليوم.
  const wirdStudents = wirdHistory?.teamId === selectedTeam ? wirdHistory.students : readCachedWird(selectedTeam);
  const wirdPastDays = !isFirstCircle && studentName
    ? (wirdStudents[normalizeStudentName(studentName)] || []).filter((d) => d.date < getRiyadhDateISO())
    : [];
  const wirdToday: Record<string, WirdSuggestion | null> = {
    hifz: suggestHifz(wirdPastDays),
    murajaa: suggestMurajaa(wirdPastDays),
  };
  // ورد الغد: الأيام السابقة + ما يسجّله المعلم الآن.
  const formHifz = effectiveItemValues.hifz;
  const formMura = effectiveItemValues.murajaa;
  const wirdFormDay: WirdDay = {
    date: getRiyadhDateISO(),
    hifzTo: formHifz && !formHifz.none ? surahPointToWird(formHifz.range.to) : null,
    hifzOk: !!formHifz && !formHifz.absent && !formHifz.none && formHifz.range.to.surahIndex !== null,
    muraFrom: formMura ? surahPointToWird(formMura.range.from) : null,
    muraTo: formMura ? surahPointToWird(formMura.range.to) : null,
    muraOk: !!formMura && !formMura.absent && formMura.range.to.surahIndex !== null,
  };
  const wirdTomorrowHifz = !isFirstCircle && studentName && formHifz && (wirdFormDay.hifzOk || formHifz.absent)
    ? suggestHifz([...wirdPastDays, wirdFormDay])
    : null;
  const wirdTomorrowMura = !isFirstCircle && studentName && formMura && (wirdFormDay.muraOk || formMura.absent)
    ? suggestMurajaa([...wirdPastDays, wirdFormDay])
    : null;

  const applyWird = (itemId: string, suggestion: WirdSuggestion) => {
    setItemValues((prev) => ({
      ...prev,
      [itemId]: {
        ...(prev[itemId] ?? emptyRegItemValue()),
        none: false,
        range: {
          from: { surahIndex: suggestion.from.surahIndex, ayah: suggestion.from.ayah },
          to: { surahIndex: suggestion.to.surahIndex, ayah: suggestion.to.ayah },
        },
      },
    }));
  };

  // ── Render ────────────────────────────────────────────────────────────
  return (
    <div style={S.page}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Tajawal:wght@400;700;800;900&display=swap');
        html, body, #root { overflow-y: auto; }
        :root, :root[data-theme="dark"] {
          color-scheme: dark;
          --fg: 255 255 255;
          --text: #eef3fb;
          --page-bg: #0b1220;
          --surface: #121b2d;
          --surface-2: #18233a;
          --sheet: #111a2c;
          --sheet-2: #162033;
          --nav-bg: #0e1626;
          --input-bg: #0f1829;
          --primary: #14b8a6;
          --gold: #fcd34d;
          --ok: #4ade80;
          --danger-text: #fca5a5;
          --accent-text: #a5b4fc;
          --info-text: #7dd3fc;
        }
        :root[data-theme="light"] {
          color-scheme: light;
          --fg: 15 23 42;
          --text: #0f172a;
          --page-bg: #f1f4f9;
          --surface: #ffffff;
          --surface-2: #f6f8fc;
          --sheet: #ffffff;
          --sheet-2: #ffffff;
          --nav-bg: #ffffff;
          --input-bg: #ffffff;
          --primary: #0d9488;
          --gold: #b45309;
          --ok: #15803d;
          --danger-text: #b91c1c;
          --accent-text: #4338ca;
          --info-text: #0369a1;
        }
        body { background: var(--page-bg); }
        input::placeholder { color: rgb(var(--fg) / 0.35); }
        @keyframes slideDown {
          from { opacity:0; transform:translateX(-50%) translateY(-14px); }
          to   { opacity:1; transform:translateX(-50%) translateY(0); }
        }
        /* أزرار مسطحة هادئة: الزر الأهم فقط يأخذ لوناً قوياً */
        .smooth-btn {
          transition: transform 0.12s ease, filter 0.16s ease, background 0.2s ease, border-color 0.2s ease, color 0.2s ease !important;
          box-shadow: none !important;
        }
        .smooth-btn:hover:not(:disabled) { filter: brightness(1.06); }
        .smooth-btn:active:not(:disabled) { transform: scale(0.97); }
        button:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
        /* لمعان يمر على الزر الرئيسي */
        .btn-shine {
          position: relative;
          overflow: hidden;
        }
        .btn-shine::after {
          content: "";
          position: absolute;
          top: 0;
          left: -60%;
          width: 40%;
          height: 100%;
          background: linear-gradient(105deg, transparent, rgb(var(--fg) / 0.35), transparent);
          transform: skewX(-20deg);
          animation: btn-shine 3.4s ease-in-out infinite;
          pointer-events: none;
        }
        @keyframes btn-shine {
          0%, 60% { left: -60%; }
          85%, 100% { left: 140%; }
        }
      `}</style>

      {/* ── Toast ── */}
      {toast && (
        <div
          style={{
            position: "fixed",
            top: "calc(20px + env(safe-area-inset-top, 0px))",
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 4000,
            background: toast.ok ? "#166534" : "#7f1d1d",
            border: `1px solid ${toast.ok ? "#4ade80" : "#f87171"}`,
            color: "#fff",
            borderRadius: 14,
            padding: "12px 22px",
            fontSize: 14,
            fontWeight: 700,
            boxShadow: "0 8px 24px rgba(0,0,0,0.5)",
            animation: "slideDown 0.3s ease-out",
            fontFamily: "'Tajawal',sans-serif",
            maxWidth: 360,
            textAlign: "center",
            lineHeight: 1.5,
          }}
        >
          {toast.msg}
        </div>
      )}

      {/* ── الرأس ── */}
      <div style={S.topBar}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
          <img
            src={riyadaMarkUrl}
            alt="فريق ريادة التطوعي"
            style={{
              width: 46,
              height: 46,
              objectFit: "contain",
              flex: "none",
              filter: "drop-shadow(0 0 1px rgba(255,255,255,0.95)) drop-shadow(0 0 4px rgba(255,255,255,0.55))",
            }}
          />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 19, fontWeight: 900, lineHeight: 1.2 }}>فريق ريادة التطوعي</div>
            <div style={{ fontSize: 12, color: "rgb(var(--fg) / 0.55)", fontWeight: 600 }}>
              {tab === "board" ? "اللوحة" : "تسجيل اليوم"} · {todayLabel()}
            </div>
          </div>
        </div>
        <button
          onClick={() => setSettingsOpen(true)}
          aria-label="الإعدادات"
          style={S.iconBtn}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
          </svg>
        </button>
      </div>

      {/* ── حالة المزامنة ── */}
      <div style={{ width: "100%", maxWidth: 430, marginBottom: 14 }}>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 7,
            fontSize: 12,
            fontWeight: 700,
            padding: "5px 12px",
            borderRadius: 999,
            color: syncSheet ? "var(--ok)" : "rgb(var(--fg) / 0.55)",
            background: syncSheet ? "rgba(34,197,94,0.1)" : "rgb(var(--fg) / 0.06)",
            border: `1px solid ${syncSheet ? "rgba(34,197,94,0.3)" : "rgb(var(--fg) / 0.12)"}`,
          }}
        >
          <span style={{ width: 7, height: 7, borderRadius: "50%", background: syncSheet ? "#22c55e" : "#94a3b8" }} />
          {syncSheet ? `متصل بالشيت · ${sheetStats.saved} محفوظ` : "المزامنة مع الشيت متوقفة"}
          {sheetStats.pending > 0 && (
            <span style={{ color: "var(--gold)" }}>· {sheetStats.pending} قيد الحفظ</span>
          )}
        </span>
      </div>

      {/* ── قائمة الإعدادات ── */}
      {settingsOpen && createPortal(
        <div
          onClick={() => setSettingsOpen(false)}
          style={{ position: "fixed", inset: 0, zIndex: 3000, background: "rgba(3,7,15,0.6)", display: "flex", alignItems: "flex-end", justifyContent: "center" }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="الإعدادات"
            style={{
              width: "100%",
              maxWidth: 480,
              maxHeight: "88vh",
              overflowY: "auto",
              background: "var(--sheet)",
              color: "var(--text)",
              borderRadius: "24px 24px 0 0",
              padding: "12px 18px calc(24px + env(safe-area-inset-bottom, 0px))",
              fontFamily: "'Tajawal',sans-serif",
              direction: "rtl",
              boxShadow: "0 -10px 40px rgba(0,0,0,0.35)",
            }}
          >
            <div style={{ width: 44, height: 5, borderRadius: 99, background: "rgb(var(--fg) / 0.2)", margin: "0 auto 14px" }} />
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
              <img src={`${import.meta.env.BASE_URL}mawadda-logo.png`} alt="مجمع المودة القرآني" style={{ height: 54, objectFit: "contain" }} />
              <button onClick={() => setSettingsOpen(false)} aria-label="إغلاق" style={S.iconBtn}>✕</button>
            </div>

            <div style={S.sheetLabel}>المظهر</div>
            <div style={{ display: "flex", gap: 6, marginBottom: 16, padding: 4, borderRadius: 14, background: "rgb(var(--fg) / 0.06)" }}>
              {([
                { id: "dark", label: "🌙 داكن" },
                { id: "light", label: "☀️ فاتح" },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  onClick={() => setTheme(opt.id)}
                  aria-pressed={theme === opt.id}
                  style={{
                    flex: 1,
                    minHeight: 44,
                    borderRadius: 11,
                    border: "none",
                    cursor: "pointer",
                    fontFamily: "'Tajawal',sans-serif",
                    fontSize: 14,
                    fontWeight: 800,
                    background: theme === opt.id ? "var(--primary)" : "transparent",
                    color: theme === opt.id ? "#fff" : "rgb(var(--fg) / 0.6)",
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div style={S.sheetLabel}>الإدارة</div>
            <SettingsRow
              icon="👥"
              title="إدارة الحلقات"
              sub="إضافة وحذف الطلاب"
              onClick={() => { setSettingsOpen(false); setRosterModalOpen(true); }}
            />
            <SettingsRow
              icon="📄"
              title="تقارير أولياء الأمور"
              sub="روابط التقارير الأسبوعية وإرسالها واتساب"
              onClick={() => { setSettingsOpen(false); window.location.hash = "#/reports"; }}
            />
            <SettingsRow
              icon="🔄"
              title="تحديث الأسماء من الشيت"
              sub={studentsLoading ? "جارٍ التحديث…" : "إعادة قراءة الحلقات والطلاب"}
              onClick={() => { if (!studentsLoading) setStudentsReloadKey((v) => v + 1); }}
            />
            <SettingsRow
              icon="📊"
              title="المزامنة مع Google Sheets"
              sub={syncSheet ? "تلقائي · مفعّل" : "متوقفة"}
              onClick={() => setSyncSheet((p) => !p)}
              trailing={
                <span
                  aria-hidden="true"
                  style={{
                    width: 46,
                    height: 28,
                    borderRadius: 999,
                    background: syncSheet ? "var(--primary)" : "rgb(var(--fg) / 0.15)",
                    position: "relative",
                    flex: "none",
                  }}
                >
                  <span style={{ position: "absolute", top: 3, [syncSheet ? "left" : "right"]: 3, width: 22, height: 22, borderRadius: "50%", background: "#fff" } as React.CSSProperties} />
                </span>
              }
            />

            <div
              style={{
                marginTop: 18,
                padding: 12,
                borderRadius: 16,
                border: "1px solid rgba(239,68,68,0.35)",
                background: "rgba(239,68,68,0.07)",
              }}
            >
              <div style={{ ...S.sheetLabel, color: "var(--danger-text)", marginTop: 0 }}>منطقة الخطر</div>
              <SettingsRow
                icon="🗑️"
                title="تصفير النقاط"
                sub="يطلب كلمة المرور والتأكيد"
                danger
                onClick={() => { setSettingsOpen(false); setResetPassword(""); setResetScope("today"); setShowReset(true); }}
              />
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* ── Items Settings Modal — بنود التسجيل ── */}
      {showItemsSettings && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1100,
            background: "rgba(0,0,0,0.75)",
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
          }}
        >
          <div
            style={{
              background: "var(--sheet)",
              border: "1.5px solid rgba(56,189,248,0.35)",
              borderRadius: "22px 22px 0 0",
              width: "100%",
              maxWidth: 430,
              maxHeight: "88vh",
              display: "flex",
              flexDirection: "column",
              padding: "18px 16px calc(30px + env(safe-area-inset-bottom, 0px))",
              fontFamily: "'Tajawal',sans-serif",
              boxSizing: "border-box" as const,
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 4,
              }}
            >
              <div style={{ color: "var(--text)", fontWeight: 900, fontSize: 16 }}>⚙️ بنود التسجيل</div>
              <button
                onClick={() => setShowItemsSettings(false)}
                className="smooth-btn"
                style={{ ...S.clearBtn, fontSize: 12 }}
              >
                ✕ إغلاق
              </button>
            </div>
            <div
              style={{
                color: "rgb(var(--fg) / 0.45)",
                fontSize: 11,
                marginBottom: 12,
                lineHeight: 1.7,
              }}
            >
              حدّد بنود التسجيل ونقاطها — تصبح رسمية وتتزامن على جميع أجهزة المعلمين خلال ثوانٍ.
              <br />النوع: «➕ إضافة نقاط» لاختيارات نقاط تحددها أنت، «✅ نعم/لا»،
              «📖 سورة من وإلى»، و«✍️ تقييم» ليكتب المعلم النقاط بنفسه وقت التسجيل.
            </div>

            <div
              style={{
                overflowY: "auto",
                flex: 1,
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              {itemsDraft.map((item, index) => (
                <div
                  key={item.id}
                  style={{
                    background: "rgb(var(--fg) / 0.04)",
                    border: "1px solid rgb(var(--fg) / 0.09)",
                    borderRadius: 14,
                    padding: "12px",
                  }}
                >
                  <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
                    <input
                      type="text"
                      value={item.label}
                      onChange={(e) => updateItemDraft(index, { label: e.target.value })}
                      placeholder="اسم البند (مثال: الحضور)"
                      style={{ ...S.input, marginBottom: 0, flex: 1, fontSize: 14, padding: "10px 12px" }}
                    />
                    {item.type !== "points" && item.type !== "rating" && (
                      <input
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        value={String(item.points)}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => {
                          const digits = e.target.value.replace(/[^0-9]/g, "");
                          updateItemDraft(index, { points: digits === "" ? 0 : Number(digits) });
                        }}
                        placeholder="النقاط"
                        title="اكتب أي عدد نقاط لهذا البند"
                        style={{
                          ...S.input,
                          marginBottom: 0,
                          width: 86,
                          fontSize: 14,
                          padding: "10px 8px",
                          textAlign: "center",
                        }}
                      />
                    )}
                    {item.type === "rating" && (
                      <div
                        style={{
                          width: 100,
                          padding: "10px 6px",
                          borderRadius: 12,
                          background: "rgba(168,85,247,0.12)",
                          border: "1px solid rgba(192,132,252,0.35)",
                          color: "var(--accent-text)",
                          textAlign: "center",
                          fontSize: 11,
                          fontWeight: 800,
                        }}
                      >
                        يكتبها المعلم
                      </div>
                    )}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {(["points", "yesno", "range", "rating"] as const).map((type) => (
                      <button
                        key={type}
                        type="button"
                        className="smooth-btn"
                        onClick={() =>
                          updateItemDraft(index, {
                            type,
                            points: type === "rating" ? 0 : item.points,
                            ...(type === "points"
                              ? { options: regItemPointOptions(item) }
                              : {}),
                          })
                        }
                        style={{
                          flex: "1 1 calc(50% - 6px)",
                          minWidth: 0,
                          padding: "8px 4px",
                          borderRadius: 10,
                          fontSize: 11,
                          fontWeight: 800,
                          fontFamily: "'Tajawal',sans-serif",
                          cursor: "pointer",
                          background:
                            item.type === type
                              ? "linear-gradient(180deg,#38bdf8,#0284c7)"
                              : "rgb(var(--fg) / 0.06)",
                          color: item.type === type ? "#fff" : "rgb(var(--fg) / 0.5)",
                          border: `1.5px solid ${item.type === type ? "#38bdf8" : "rgb(var(--fg) / 0.12)"}`,
                        }}
                      >
                        {REG_ITEMS_TYPE_LABELS[type]}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="smooth-btn"
                      onClick={() => moveItemDraft(index, -1)}
                      disabled={index === 0}
                      style={{ ...S.clearBtn, padding: "8px 10px" }}
                    >
                      ▲
                    </button>
                    <button
                      type="button"
                      className="smooth-btn"
                      onClick={() => moveItemDraft(index, 1)}
                      disabled={index === itemsDraft.length - 1}
                      style={{ ...S.clearBtn, padding: "8px 10px" }}
                    >
                      ▼
                    </button>
                    <button
                      type="button"
                      className="smooth-btn"
                      onClick={() => removeItemDraft(index)}
                      style={{ ...S.clearBtn, padding: "8px 10px", color: "var(--danger-text)" }}
                    >
                      🗑
                    </button>
                  </div>

                  {item.type === "points" && (
                    <div
                      style={{
                        marginTop: 10,
                        padding: 10,
                        borderRadius: 12,
                        background: "rgba(56,189,248,0.06)",
                        border: "1px solid rgba(56,189,248,0.18)",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          marginBottom: 8,
                        }}
                      >
                        <span style={{ color: "var(--info-text)", fontSize: 12, fontWeight: 800 }}>
                          اختيارات النقاط: {regItemPointOptions(item).length}
                        </span>
                        <button
                          type="button"
                          className="smooth-btn"
                          onClick={() => addPointOptionDraft(index)}
                          style={{ ...S.clearBtn, padding: "7px 10px", color: "var(--info-text)", fontSize: 11 }}
                        >
                          ＋ إضافة خيار
                        </button>
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                        {regItemPointOptions(item).map((option, optionIndex) => (
                          <div
                            key={`${item.id}-option-${optionIndex}`}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 5,
                              flex: "1 1 118px",
                              minWidth: 0,
                            }}
                          >
                            <span style={{ color: "rgb(var(--fg) / 0.4)", fontSize: 10, whiteSpace: "nowrap" }}>
                              خيار {optionIndex + 1}
                            </span>
                            <input
                              type="text"
                              inputMode="numeric"
                              pattern="[0-9]*"
                              value={String(option)}
                              onFocus={(e) => e.currentTarget.select()}
                              onChange={(e) => {
                                const digits = e.target.value.replace(/[^0-9]/g, "");
                                updatePointOptionDraft(index, optionIndex, digits === "" ? 0 : Number(digits));
                              }}
                              style={{
                                ...S.input,
                                marginBottom: 0,
                                minWidth: 0,
                                flex: 1,
                                padding: "8px 6px",
                                textAlign: "center",
                                fontSize: 13,
                              }}
                            />
                            <button
                              type="button"
                              className="smooth-btn"
                              onClick={() => removePointOptionDraft(index, optionIndex)}
                              disabled={regItemPointOptions(item).length <= 1}
                              style={{
                                ...S.clearBtn,
                                padding: "7px 8px",
                                color: regItemPointOptions(item).length <= 1 ? "rgb(var(--fg) / 0.2)" : "#f87171",
                              }}
                            >
                              ✕
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}
              {itemsDraft.length === 0 && (
                <div
                  style={{
                    color: "rgb(var(--fg) / 0.4)",
                    fontSize: 12,
                    textAlign: "center",
                    padding: 20,
                  }}
                >
                  لا توجد بنود — أضف بنداً واحداً على الأقل
                </div>
              )}
            </div>

            {/* زر الإضافة مثبّت أسفل القائمة (خارج منطقة التمرير) حتى يبقى ظاهراً دائماً */}
            <button
              type="button"
              onClick={addItemDraft}
              className="smooth-btn btn-shine"
              style={{
                marginTop: 10,
                padding: "13px",
                borderRadius: 14,
                border: "1.5px dashed rgba(56,189,248,0.5)",
                background: "rgba(56,189,248,0.08)",
                color: "var(--info-text)",
                fontFamily: "'Tajawal',sans-serif",
                fontSize: 14,
                fontWeight: 800,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              ＋ إضافة بند جديد
            </button>

            <input
              type="password"
              value={itemsPassword}
              onChange={(e) => setItemsPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !itemsSaving) saveItemsDraft();
              }}
              placeholder="🔒 كلمة مرور الإدارة (نفس كلمة مرور التصفير)"
              autoComplete="off"
              dir="ltr"
              style={{
                width: "100%",
                boxSizing: "border-box" as const,
                marginTop: 12,
                padding: "13px 14px",
                borderRadius: 14,
                border: "1.5px solid rgba(56,189,248,0.35)",
                background: "var(--input-bg)",
                color: "var(--text)",
                outline: "none",
                fontSize: 14,
                fontWeight: 700,
                textAlign: "center",
                fontFamily: "'Tajawal',sans-serif",
              }}
            />
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button
                type="button"
                onClick={resetItemsDraft}
                className="smooth-btn"
                style={{ ...S.clearBtn, padding: "13px 12px", fontSize: 12, whiteSpace: "nowrap" }}
              >
                ↩️ الافتراضي
              </button>
              <button
                type="button"
                onClick={saveItemsDraft}
                disabled={itemsSaving}
                className={itemsSaving ? "smooth-btn" : "smooth-btn btn-shine"}
                style={{
                  flex: 1,
                  padding: "13px",
                  borderRadius: 14,
                  border: "none",
                  background: itemsSaving
                    ? "rgb(var(--fg) / 0.1)"
                    : "linear-gradient(180deg,#22c55e,#15803d)",
                  color: itemsSaving ? "rgb(var(--fg) / 0.4)" : "#fff",
                  fontFamily: "'Tajawal',sans-serif",
                  fontSize: 14,
                  fontWeight: 900,
                  cursor: itemsSaving ? "not-allowed" : "pointer",
                }}
              >
                {itemsSaving ? "⏳ جارٍ الحفظ..." : "💾 حفظ وتفعيل عند الجميع"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Reset Confirmation Modal ── */}
      {showReset && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1000,
            background: "rgba(0,0,0,0.7)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
          }}
        >
          <div
            style={{
              background: "var(--sheet-2)",
              border: "1.5px solid rgba(239,68,68,0.5)",
              borderRadius: 20,
              padding: "28px 24px",
              maxWidth: 340,
              width: "100%",
              fontFamily: "'Tajawal',sans-serif",
              textAlign: "center",
            }}
          >
            <div style={{ fontSize: 40, marginBottom: 12 }}>⚠️</div>
            <div style={{ color: "var(--text)", fontSize: 17, fontWeight: 800, marginBottom: 8 }}>
              اختر نوع التصفير
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 8,
                marginBottom: 16,
              }}
            >
              {[
                { id: "today" as const, label: "اليوم فقط", icon: "🧪" },
                { id: "all" as const, label: "جميع الأيام", icon: "🧨" },
              ].map((item) => {
                const active = resetScope === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="smooth-btn"
                    onClick={() => setResetScope(item.id)}
                    style={{
                      padding: "12px 8px",
                      borderRadius: 14,
                      border: `1.5px solid ${active ? "#f87171" : "rgb(var(--fg) / 0.13)"}`,
                      background: active
                        ? "linear-gradient(180deg,rgba(239,68,68,0.4),rgba(153,27,27,0.35))"
                        : "rgb(var(--fg) / 0.06)",
                      color: active ? "var(--text)" : "rgb(var(--fg) / 0.55)",
                      fontFamily: "'Tajawal',sans-serif",
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: "pointer",
                      boxShadow: active
                        ? "0 4px 16px rgba(239,68,68,0.3), inset 0 1px 0 rgba(255,255,255,0.15)"
                        : "none",
                    }}
                  >
                    {item.icon} {item.label}
                  </button>
                );
              })}
            </div>
            <div
              style={{
                color: "rgb(var(--fg) / 0.55)",
                fontSize: 13,
                marginBottom: 20,
                lineHeight: 1.7,
                background: "rgb(var(--fg) / 0.06)",
                border: "1px solid rgb(var(--fg) / 0.08)",
                borderRadius: 14,
                padding: "12px",
              }}
            >
              {resetScope === "today" ? (
                <>
                  سيتم مسح <span style={{ color: "var(--gold)", fontWeight: 700 }}>تسجيلات اليوم فقط</span> من قوقل شيت والتقارير.
                  <br />وسيتم طرح مجموع نقاط اليوم من شاشة المسابقة حتى لا تبقى نقاط التجربة.
                  <br />
                  <span style={{ color: "var(--danger-text)", fontWeight: 700 }}>أسماء الطلاب وباقي الأيام لن تُحذف.</span>
                </>
              ) : (
                <>
                  سيتم مسح <span style={{ color: "var(--gold)", fontWeight: 700 }}>كل الأيام</span> بضغطة واحدة:
                  <br />🔢 نقاط الفصول الخمسة ← صفر
                  <br />📊 قاعدة البيانات والتقارير ← ممسوحة
                  <br />
                  <span style={{ color: "var(--danger-text)", fontWeight: 700 }}>أسماء الطلاب في أوراق الفصول لن تُحذف.</span>
                </>
              )}
            </div>
            <input
              type="password"
              value={resetPassword}
              onChange={(e) => setResetPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !resetting) handleReset();
              }}
              placeholder="أدخل كلمة مرور التصفير"
              autoComplete="off"
              dir="ltr"
              style={{
                width: "100%",
                boxSizing: "border-box",
                marginBottom: 14,
                padding: "12px 14px",
                borderRadius: 12,
                border: "1px solid rgba(239,68,68,0.45)",
                background: "var(--input-bg)",
                color: "var(--text)",
                outline: "none",
                fontSize: 14,
                fontWeight: 700,
                textAlign: "center",
                fontFamily: "'Tajawal',sans-serif",
              }}
            />
            <div style={{ display: "flex", gap: 10 }}>
              <button
                onClick={() => { setShowReset(false); setResetPassword(""); setResetScope("today"); }}
                className="smooth-btn"
                style={{
                  flex: 1,
                  padding: "12px",
                  borderRadius: 14,
                  border: "1px solid rgb(var(--fg) / 0.15)",
                  background: "rgb(var(--fg) / 0.07)",
                  color: "rgb(var(--fg) / 0.7)",
                  fontFamily: "'Tajawal',sans-serif",
                  fontSize: 14,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                إلغاء
              </button>
              <button
                onClick={handleReset}
                disabled={resetting || !resetPassword.trim()}
                className="smooth-btn"
                style={{
                  flex: 1,
                  padding: "12px",
                  borderRadius: 14,
                  border: "none",
                  position: "relative",
                  overflow: "hidden",
                  background: resetting || !resetPassword.trim()
                    ? "rgb(var(--fg) / 0.1)"
                    : "linear-gradient(180deg,#ef4444,#b91c1c)",
                  color: resetting || !resetPassword.trim() ? "rgb(var(--fg) / 0.3)" : "#fff",
                  fontFamily: "'Tajawal',sans-serif",
                  fontSize: 14,
                  fontWeight: 800,
                  cursor: resetting || !resetPassword.trim() ? "not-allowed" : "pointer",
                  boxShadow: resetting || !resetPassword.trim()
                    ? "none"
                    : "0 4px 18px rgba(239,68,68,0.4), inset 0 1px 0 rgba(255,255,255,0.25)",
                }}
              >
                {resetting ? "⏳ جارٍ..." : resetScope === "today" ? "🧪 صفّر اليوم" : "🧨 صفّر الكل"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── مدراء النوافذ (تبقى متاحة من أي تبويب) ── */}
      <RosterManager
        open={rosterModalOpen}
        onClose={() => setRosterModalOpen(false)}
        schoolClasses={schoolClasses}
        onClassesRefresh={() => setStudentsReloadKey((v) => v + 1)}
        showToast={showToast}
      />
      <RegistrationsManager
        open={historyModalOpen}
        onClose={() => {
          setHistoryModalOpen(false);
          setHistoryClosedCount((v) => v + 1);
        }}
        schoolClasses={schoolClasses}
        showToast={showToast}
      />

      {tab === "board" && (
      <>
      {/* ── Current Standings ── */}
      <div style={{ ...S.card, padding: "14px 16px", marginBottom: 14 }}>
        <div style={S.sectionTitle}>🏆 الترتيب الحالي</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {ranked.map((team, i) => (
            <div
              key={team.id}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                background: i === 0 ? `${team.color}1a` : "rgb(var(--fg) / 0.03)",
                border: `1px solid ${i === 0 ? `${team.color}55` : "rgb(var(--fg) / 0.06)"}`,
                borderRadius: 10,
                padding: "8px 12px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 16, minWidth: 22, textAlign: "center" }}>
                  {MEDALS[i] || `${i + 1}`}
                </span>
                <div
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: "50%",
                    background: team.color,
                    boxShadow: `0 0 6px ${team.color}`,
                  }}
                />
                <span style={{ color: "var(--text)", fontWeight: 700, fontSize: 13 }}>
                  {getTeamName(team.id, team.name || team.id)}
                </span>
              </div>
              <span style={{ color: "var(--gold)", fontWeight: 800, fontSize: 13, fontFamily: "monospace" }}>
                {formatPoints(getTeamLocationPoints(team))} نقطة
              </span>
            </div>
          ))}
        </div>
      </div>

      <WeeklyStars
        schoolClasses={schoolClasses}
        refreshKey={sheetStats.saved + studentsReloadKey}
        fullRefreshKey={historyClosedCount}
        defaultExpanded
      />
      </>
      )}

      {tab === "register" && (
      <>

      {/* ── Undo Button ── */}
      {lastAction && (
        <button
          onClick={handleUndo}
          disabled={undoing}
          className="smooth-btn"
          style={{
            width: "100%",
            maxWidth: 430,
            marginBottom: 14,
            padding: "12px 16px",
            borderRadius: 16,
            border: "1.5px solid rgba(248,113,113,0.45)",
            background: "linear-gradient(180deg,rgba(239,68,68,0.32),rgba(153,27,27,0.3))",
            color: "var(--danger-text)",
            fontFamily: "'Tajawal',sans-serif",
            fontSize: 13,
            fontWeight: 800,
            cursor: undoing ? "not-allowed" : "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            boxShadow: "0 4px 18px rgba(239,68,68,0.2), inset 0 1px 0 rgba(255,255,255,0.12)",
          }}
        >
          {undoing
            ? "⏳ جارٍ التراجع..."
            : `↩️ تراجع: ${lastAction.points > 0 ? "+" + lastAction.points : lastAction.points} لـ${lastAction.teamName}${lastAction.studentName ? ` (${lastAction.studentName})` : ""}`}
        </button>
      )}

      {/* ── Main Card ── */}
      <div style={S.card}>
        {/* Mode toggle — مفتاح مقسّم بنمط حبوب */}
        <div
          style={{
            display: "flex",
            gap: 6,
            marginBottom: 20,
            padding: 5,
            borderRadius: 18,
            background: "rgb(var(--fg) / 0.06)",
            border: "1px solid rgb(var(--fg) / 0.08)",
            boxShadow: "inset 0 1px 0 rgba(255,255,255,0.04), 0 8px 24px rgba(0,0,0,0.12)",
          }}
        >
          <button
            onClick={() => setQuickMode(false)}
            className="smooth-btn"
            style={{
              flex: 1,
              padding: "11px",
              borderRadius: 14,
              border: "none",
              cursor: "pointer",
              fontFamily: "'Tajawal',sans-serif",
              fontWeight: 800,
              fontSize: 13,
              background: !quickMode
                ? `linear-gradient(180deg,${accentColor},${accentColor}cc)`
                : "transparent",
              color: !quickMode ? "#fff" : "rgb(var(--fg) / 0.45)",
              boxShadow: !quickMode
                ? `0 4px 16px ${accentColor}55, inset 0 1px 0 rgba(255,255,255,0.3)`
                : "none",
            }}
          >
            📋 التسجيل
          </button>
          <button
            onClick={() => setQuickMode(true)}
            className="smooth-btn"
            style={{
              flex: 1,
              padding: "11px",
              borderRadius: 14,
              border: "none",
              cursor: "pointer",
              fontFamily: "'Tajawal',sans-serif",
              fontWeight: 800,
              fontSize: 13,
              background: quickMode
                ? "linear-gradient(180deg,#fbbf24,#d97706)"
                : "transparent",
              color: quickMode ? "#fff" : "rgb(var(--fg) / 0.45)",
              boxShadow: quickMode
                ? "0 4px 16px rgba(245,158,11,0.5), inset 0 1px 0 rgba(255,255,255,0.3)"
                : "none",
            }}
          >
            ⚡ سريع
          </button>
        </div>

        {/* ── الخطوة ١: الحلقة ── */}
        <StepLabel n={1}>الحلقة</StepLabel>
        {studentsLoading && schoolClasses.length === 0 && (
          <div style={{ color: "rgb(var(--fg) / 0.5)", fontSize: 12, textAlign: "center", padding: "14px 8px" }}>
            ⏳ جارٍ تحميل الفصول من Google Sheets...
          </div>
        )}
        {studentsError && schoolClasses.length === 0 && (
          <div style={{ color: "var(--danger-text)", fontSize: 12, textAlign: "center", padding: "14px 8px", lineHeight: 1.7 }}>
            ⚠️ {studentsError}
          </div>
        )}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${Math.min(Math.max(visibleClassTeams.length, 1), 4)}, minmax(0, 1fr))`,
            gap: 8,
            marginBottom: 18,
          }}
        >
          {[...visibleClassTeams]
            .sort((a, b) => safeNumber(a.slot) - safeNumber(b.slot))
            .map((team) => {
              const on = selectedTeam === team.id;
              return (
                <button
                  key={team.id}
                  onClick={() => {
                    setSelected(on ? "" : team.id);
                    setStudentSearch("");
                  }}
                  className="smooth-btn"
                  aria-pressed={on}
                  style={{
                    minHeight: 46,
                    borderRadius: 12,
                    cursor: "pointer",
                    border: `1.5px solid ${on ? team.color : "rgb(var(--fg) / 0.1)"}`,
                    background: on ? `${team.color}26` : "var(--surface-2)",
                    color: on ? "var(--text)" : "rgb(var(--fg) / 0.65)",
                    fontFamily: "'Tajawal',sans-serif",
                    fontWeight: 800,
                    fontSize: 13,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    padding: "6px 4px",
                  }}
                >
                  <span style={{ width: 9, height: 9, borderRadius: "50%", background: team.color, flex: "none" }} />
                  {getTeamName(team.id, team.name || team.id).replace(/^حلقة\s*/, "")}
                </button>
              );
            })}
        </div>

        {/* ── الخطوة ٢: الطالب (التسجيل العادي فقط) ── */}
        {!quickMode && visibleClassTeams
          .filter((team) => team.id === selectedTeam)
          .map((team) => (
            <div key={team.id} style={{ marginBottom: 18 }}>
              <StepLabel n={2} meta={(teamStudents[team.id] || []).length ? `سُجّل ${(teamStudents[team.id] || []).filter((st) => doneTodayNames.has(normalizeStudentName(st.name))).length} من ${(teamStudents[team.id] || []).length}` : undefined}>
                الطالب
              </StepLabel>
                    {studentsError && (teamStudents[team.id] || []).length > 0 && (
                      <div
                        style={{
                          color: "rgba(251,191,36,0.85)",
                          fontSize: 10,
                          fontWeight: 700,
                          padding: "4px 4px 8px",
                          textAlign: "center",
                          lineHeight: 1.6,
                        }}
                      >
                        ⚠️ تعذر تحديث الأسماء — تعرض آخر نسخة محفوظة
                      </div>
                    )}
              {(teamStudents[team.id] || []).length > 8 && (
                <input
                  value={studentSearch}
                  onChange={(e) => setStudentSearch(e.target.value)}
                  placeholder="🔍 ابحث عن اسم…"
                  style={{ ...S.input, padding: "11px 14px", fontSize: 15, marginBottom: 8 }}
                />
              )}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 7 }}>
                    {(() => {
                      const allStudentsForTeam = teamStudents[team.id] || [];
                      const query = studentSearch.trim();
                      const studentsForTeam = query
                        ? allStudentsForTeam.filter((st) => st.name.includes(query))
                        : allStudentsForTeam;

                      if (studentsLoading && !studentsForTeam.length) {
                        return (
                          <div style={{ color: "rgb(var(--fg) / 0.45)", fontSize: 12, padding: "12px", textAlign: "center" }}>
                            ⏳ جارٍ تحميل الفصول وأسماء الطلاب من Google Sheets...
                          </div>
                        );
                      }

                      if (studentsError && !studentsForTeam.length) {
                        return (
                          <div style={{ color: "var(--danger-text)", fontSize: 12, padding: "12px", textAlign: "center", lineHeight: 1.7 }}>
                            ⚠️ {studentsError}
                            <br />تأكد من نشر Apps Script ثم اضغط زر 🔄 الطلاب.
                          </div>
                        );
                      }

                      if (!studentsForTeam.length && query) {
                        return (
                          <div style={{ color: "rgb(var(--fg) / 0.45)", fontSize: 13, padding: "12px", textAlign: "center", gridColumn: "1 / -1" }}>
                            لا يوجد طالب بهذا الاسم
                          </div>
                        );
                      }

                      if (!studentsForTeam.length) {
                        return (
                          <div style={{ color: "rgb(var(--fg) / 0.45)", fontSize: 12, padding: "12px", textAlign: "center", lineHeight: 1.7 }}>
                            لا توجد أسماء في ورقة الفصل {getTeamName(team.id, team.name || team.id)}.
                            <br />اكتب الأسماء في العمود A، ثم اضغط 🔄 الطلاب.
                          </div>
                        );
                      }

                      return studentsForTeam.map((student) => {
                        const isSelectedStudent = studentName === student.name;
                        const doneToday = !isSelectedStudent && doneTodayNames.has(normalizeStudentName(student.name));
                        const firstCircleTeam = isFirstCircleTeam(team.id);
                        const rememberedTrack = firstCircleTeam ? readRememberedTrack(student.name) : null;
                        const trackMeta = rememberedTrack && rememberedTrack !== "hifz-review"
                          ? getFirstCircleTrackMeta(rememberedTrack)
                          : null;

                        return (
                          <button
                            key={student.name}
                            className="smooth-btn"
                            onClick={() => {
                              const nextSelected = isSelectedStudent ? "" : student.name;
                              setStudent(nextSelected);

                              if (firstCircleTeam) {
                                setFirstCircleTrack(
                                  nextSelected
                                    ? rememberedTrack || normalizeFirstCircleTrack(student.track)
                                    : null,
                                );
                                setFirstCircleScoreValue(null);
                                setNuraniaLesson(null);
                                setLessonPickerOpen(false);
                                setLessonSearch("");
                                setNuraniaFromText("");
                                setNuraniaToText("");
                                setTilawaSurah(null);
                                setTilawaPickerOpen(false);
                                setTilawaFromAyah("");
                                setTilawaToAyah("");
                              }
                            }}
                            style={{
                              minHeight: 46,
                              padding: "10px 12px",
                              borderRadius: 12,
                              cursor: "pointer",
                              fontFamily: "'Tajawal',sans-serif",
                              fontSize: 14,
                              fontWeight: 700,
                              textAlign: "right",
                              background: isSelectedStudent
                                ? team.color
                                : doneToday
                                ? "transparent"
                                : "var(--surface-2)",
                              color: isSelectedStudent ? "#fff" : doneToday ? "rgb(var(--fg) / 0.5)" : "var(--text)",
                              border: `1.5px ${doneToday ? "dashed" : "solid"} ${isSelectedStudent ? team.color : "rgb(var(--fg) / 0.12)"}`,
                              boxShadow: isSelectedStudent
                                ? `0 4px 16px ${team.color}55, inset 0 1px 0 rgba(255,255,255,0.25)`
                                : "none",
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 10,
                            }}
                          >
                            <span>{student.name}</span>
                            <span style={{ display: "flex", alignItems: "center", gap: 7 }}>
                              {ENABLE_FIRST_CIRCLE_TRACKS && trackMeta && (
                                <span style={{ fontSize: 10, opacity: 0.92, whiteSpace: "nowrap" }}>
                                  {trackMeta.icon} {trackMeta.label}
                                </span>
                              )}
                              {isSelectedStudent && <span style={{ fontSize: 16 }}>✔</span>}
                              {doneToday && (
                                <span title="مسجّل اليوم" style={{ color: "var(--ok)", fontSize: 14, fontWeight: 900 }}>✓</span>
                              )}
                            </span>
                          </button>
                        );
                      });
                    })()}
              </div>
            </div>
          ))}

        {studentName && !quickMode && <StepLabel n={3}>التقييم</StepLabel>}

        {/* ── Quick Mode ── */}
        {quickMode && (
          <div
            style={{
              background: "rgba(245,158,11,0.08)",
              border: "1.5px solid rgba(245,158,11,0.3)",
              borderRadius: 16,
              padding: "16px",
              marginBottom: 8,
            }}
          >
            <div
              style={{
                color: "var(--gold)",
                fontSize: 12,
                fontWeight: 700,
                marginBottom: 12,
                textAlign: "center",
              }}
            >
              ⚡ نقاط للحلقة كاملة، لا تُوزّع على الطلاب
            </div>
            <label style={{ ...S.label, color: "rgba(245,158,11,0.7)" }}>
              عدد النقاط{selectedTeam ? ` — ${getTeamName(selectedTeam)}` : ""}
            </label>
            <input
              type="number"
              value={quickPts}
              onChange={(e) => setQuickPts(e.target.value)}
              style={{
                ...S.input,
                marginBottom: 12,
                borderColor: "rgba(245,158,11,0.4)",
                background: "rgba(245,158,11,0.06)",
              }}
              placeholder="مثال: 50"
            />
            <button
              onClick={handleQuick}
              disabled={!canQuick}
              className={canQuick ? "smooth-btn btn-shine" : "smooth-btn"}
              style={{
                width: "100%",
                padding: "14px",
                borderRadius: 16,
                border: "none",
                position: "relative",
                overflow: "hidden",
                fontFamily: "'Tajawal',sans-serif",
                fontSize: 16,
                fontWeight: 900,
                cursor: canQuick ? "pointer" : "not-allowed",
                background: canQuick
                  ? "linear-gradient(180deg,#fbbf24,#d97706)"
                  : "rgb(var(--fg) / 0.07)",
                color: canQuick ? "#fff" : "rgb(var(--fg) / 0.3)",
                boxShadow: canQuick
                  ? "0 6px 22px rgba(245,158,11,0.5), inset 0 1px 0 rgba(255,255,255,0.3)"
                  : "none",
              }}
            >
              {sending
                ? "⏳ جارٍ..."
                : !selectedTeam
                ? "👆 اختر الحلقة أولاً"
                : `⚡ إضافة ${quickPts || 0} نقطة للحلقة`}
            </button>
          </div>
        )}

        {/* ── Full Registration Mode ── */}
        {!quickMode && studentName && (
          <div>
            {ENABLE_FIRST_CIRCLE_TRACKS && isFirstCircle && (
              <div style={{ marginBottom: 16 }}>
                <label style={S.label}>
                  🧭 مسار الطالب
                  <span style={S.hint}>(يتذكّره الجهاز للمرة القادمة)</span>
                </label>
                <div style={{ display: "flex", gap: 6 }}>
                  {[FIRST_CIRCLE_TRACKS[2], FIRST_CIRCLE_TRACKS[0], FIRST_CIRCLE_TRACKS[1]].map((track) => (
                    <OptionBtn
                      key={track.id}
                      active={firstCircleTrack === track.id}
                      accentColor={accentColor}
                      onClick={() => {
                        if (firstCircleTrack === track.id) return;
                        setFirstCircleTrack(track.id);
                        rememberTrack(studentName, track.id);
                        setFirstCircleScoreValue(null);
                        setNuraniaLesson(null);
                        setNuraniaFromText("");
                        setNuraniaToText("");
                        setTilawaSurah(null);
                        setTilawaFromAyah("");
                        setTilawaToAyah("");
                      }}
                    >
                      {track.icon} {track.label}
                    </OptionBtn>
                  ))}
                </div>
              </div>
            )}

            {/* بنود التسجيل الديناميكية — تُعرض حسب النوع الذي حددته الإدارة */}
            {regItems.map((item) => {
              const v = itemValues[item.id] ?? emptyRegItemValue();
              // في مسار النورانية أو التلاوة يُستبدل الحفظ والمراجعة بتقييم المسار.
              if (usesFirstCircleSpecialTrack && item.type === "range") return null;

              // ── بند «إضافة نقاط»: المعلم يختار من الخيارات التي اعتمدتها الإدارة ──
              if (item.type === "points") {
                const options = regItemPointOptions(item);
                return (
                  <div key={item.id} style={{ marginBottom: 16 }}>
                    <label style={S.label}>
                      ➕ {item.label}
                      {v.selectedPoints !== null && <span style={S.badge}>+{v.selectedPoints}</span>}
                    </label>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      {options.map((opt, optionIndex) => {
                        const active = v.selectedPoints === opt || (v.selectedPoints === null && v.on && item.points === opt);
                        return (
                          <button
                            key={`${item.id}-register-option-${optionIndex}-${opt}`}
                            type="button"
                            className="smooth-btn"
                            onClick={() =>
                              setItemValues((prev) => ({
                                ...prev,
                                [item.id]: {
                                  ...(prev[item.id] ?? emptyRegItemValue()),
                                  on: false,
                                  selectedPoints: active ? null : opt,
                                },
                              }))
                            }
                            style={{
                              flex: "1 1 82px",
                              minWidth: 72,
                              padding: "11px 8px",
                              borderRadius: 12,
                              cursor: "pointer",
                              fontFamily: "'Tajawal',sans-serif",
                              fontSize: 14,
                              fontWeight: 900,
                              background: active
                                ? "linear-gradient(180deg,#22c55e,#15803d)"
                                : "rgb(var(--fg) / 0.07)",
                              color: active ? "#fff" : "rgb(var(--fg) / 0.6)",
                              border: `1.5px solid ${active ? "#4ade80" : "rgb(var(--fg) / 0.12)"}`,
                              boxShadow: active ? "0 4px 16px rgba(34,197,94,0.35)" : "none",
                            }}
                          >
                            {opt} نقطة
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              }

              // ── بند «تقييم»: المعلم يكتب النقاط بنفسه في كل تسجيل ──
              if (item.type === "rating") {
                return (
                  <div
                    key={item.id}
                    style={{
                      background: v.manualPoints !== null ? "rgba(168,85,247,0.10)" : "rgb(var(--fg) / 0.04)",
                      border: `1.5px solid ${v.manualPoints !== null ? "#a855f7" : "rgb(var(--fg) / 0.1)"}`,
                      borderRadius: 14,
                      padding: "14px 16px",
                      marginBottom: 16,
                    }}
                  >
                    <label style={{ ...S.label, marginBottom: 8 }}>
                      ✍️ {item.label}
                      <span style={S.hint}>(اكتب النقاط لهذا الطالب)</span>
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={v.manualPoints === null ? "" : String(v.manualPoints)}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/[^0-9]/g, "");
                        setItemValues((prev) => ({
                          ...prev,
                          [item.id]: {
                            ...(prev[item.id] ?? emptyRegItemValue()),
                            manualPoints: digits === "" ? null : Number(digits),
                          },
                        }));
                      }}
                      placeholder="مثال: 20"
                      style={{
                        ...S.input,
                        marginBottom: 0,
                        width: "100%",
                        boxSizing: "border-box",
                        textAlign: "center",
                        fontSize: 18,
                        fontWeight: 900,
                        padding: "12px",
                      }}
                    />
                  </div>
                );
              }

              // ── بند «نعم / لا» (مثل إحضار الحقيبة) ──
              if (item.type === "yesno") {
                return (
                  <div key={item.id}>
                    <label style={S.label}>
                      🎯 {item.label}
                      <span style={S.hint}>(+{item.points})</span>
                      {v.value !== null && (
                        <span style={S.badge}>{v.value ? "✔ نعم" : "✘ لا"}</span>
                      )}
                    </label>
                    <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
                      <OptionBtn
                        active={v.value === true}
                        accentColor={accentColor}
                        onClick={() =>
                          setItemValues((prev) => ({
                            ...prev,
                            [item.id]: { ...(prev[item.id] ?? emptyRegItemValue()), value: true },
                          }))
                        }
                      >
                        ✅ نعم
                      </OptionBtn>
                      <OptionBtn
                        active={v.value === false}
                        danger
                        accentColor={accentColor}
                        onClick={() =>
                          setItemValues((prev) => ({
                            ...prev,
                            [item.id]: { ...(prev[item.id] ?? emptyRegItemValue()), value: false },
                          }))
                        }
                      >
                        ❌ لا
                      </OptionBtn>
                      {v.value !== null && (
                        <button
                          onClick={() => {
                            setItemValues((prev) => {
                              const next = { ...prev };
                              delete next[item.id];
                              return next;
                            });
                          }}
                          className="smooth-btn"
                          style={S.clearBtn}
                        >
                          ↺ إلغاء
                        </button>
                      )}
                    </div>
                  </div>
                );
              }

              // ── بند «سورة من وإلى» (مثل الحفظ والمراجعة) ──
              const hasFrom = v.range.from.surahIndex !== null;
              const hasTo = v.range.to.surahIndex !== null;
              const rangeLabel = surahRangeLabel(v.range);
              // «لم يسمع» و«لا يوجد» يعطّلان النقاط، و«لا يوجد» فقط يعطّل السورة:
              // مع «لم يسمع» تبقى السورة المقررة على الطالب محفوظة في التقرير.
              const locked = v.absent || !!v.none;
              const rangeLocked = !!v.none;
              const effective = effectiveItemValues[item.id] ?? v;
              // النقاط المظللة: المختارة، أو الافتراضية عند اكتمال السورة بدون اختيار.
              const shownScore = v.score ?? (hasFrom && hasTo ? regItemRangeScore(item, v) : null);
              const canBeNone = item.id === "hifz";
              return (
                <div key={item.id} style={{ marginBottom: 16 }}>
                  <label style={S.label}>
                    📖 {item.label}
                    <span style={S.hint}>(السورة اختيارية)</span>
                    {v.absent && <span style={S.badge}>لم يسمع</span>}
                    {v.none && (
                      <span style={S.badge}>لا يوجد = المراجعة +{regItemRangeScore(item, effective)}</span>
                    )}
                    {!locked && regItemRangeHasPoints(v) && (
                      <span style={S.badge}>+{regItemRangeScore(item, v)} ✔</span>
                    )}
                  </label>
                  <div
                    style={{
                      marginBottom: 8,
                      background: "rgb(var(--fg) / 0.03)",
                      border: "1px solid rgb(var(--fg) / 0.08)",
                      borderRadius: 14,
                      padding: "10px 12px",
                      opacity: rangeLocked ? 0.45 : 1,
                    }}
                  >
                    {(() => {
                      const suggestion = wirdToday[item.id];
                      if (!suggestion || rangeLocked || v.absent) return null;
                      const applied =
                        v.range.from.surahIndex === suggestion.from.surahIndex &&
                        v.range.from.ayah === suggestion.from.ayah &&
                        v.range.to.surahIndex === suggestion.to.surahIndex &&
                        v.range.to.ayah === suggestion.to.ayah;
                      return (
                        <button
                          onClick={() => applyWird(item.id, suggestion)}
                          disabled={applied}
                          className="smooth-btn"
                          style={{
                            width: "100%",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            marginBottom: 8,
                            padding: "8px 10px",
                            borderRadius: 10,
                            border: `1.5px dashed ${applied ? "rgb(var(--fg) / 0.12)" : accentColor}`,
                            background: applied ? "transparent" : `${accentColor}12`,
                            color: "var(--text)",
                            fontFamily: "'Tajawal',sans-serif",
                            fontSize: 12.5,
                            cursor: applied ? "default" : "pointer",
                            textAlign: "right",
                          }}
                        >
                          <span>
                            💡 الورد المقترح: <b>{wirdLabel(suggestion)}</b>
                            <span style={{ color: "rgb(var(--fg) / 0.5)" }}> · {wirdAmountLabel(suggestion)}</span>
                          </span>
                          <span style={{ fontWeight: 800, color: applied ? "var(--ok)" : accentColor, whiteSpace: "nowrap" }}>
                            {applied ? "✓ معتمد" : "اعتماد"}
                          </span>
                        </button>
                      );
                    })()}
                    {rangeLabel && !rangeLocked && (
                      <div
                        style={{
                          color: accentColor,
                          fontSize: 12,
                          fontWeight: 700,
                          marginBottom: 8,
                          textAlign: "center",
                        }}
                      >
                        {rangeLabel}
                      </div>
                    )}
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        onClick={() => setPickerTarget({ itemId: item.id, side: "from" })}
                        disabled={rangeLocked}
                        className="smooth-btn"
                        style={{
                          flex: 1,
                          padding: "9px 8px",
                          borderRadius: 10,
                          cursor: rangeLocked ? "not-allowed" : "pointer",
                          fontFamily: "'Tajawal',sans-serif",
                          fontSize: 12,
                          fontWeight: 700,
                          background: hasFrom ? `${accentColor}25` : "rgb(var(--fg) / 0.06)",
                          border: `1.5px solid ${hasFrom ? accentColor : "rgb(var(--fg) / 0.12)"}`,
                          color: hasFrom ? "var(--text)" : "rgb(var(--fg) / 0.4)",
                        }}
                      >
                        {hasFrom
                          ? `من: ${formatSurahPoint(v.range.from)}`
                          : "📍 من (سورة + آية)"}
                      </button>
                      <button
                        onClick={() => setPickerTarget({ itemId: item.id, side: "to" })}
                        disabled={rangeLocked}
                        className="smooth-btn"
                        style={{
                          flex: 1,
                          padding: "9px 8px",
                          borderRadius: 10,
                          cursor: rangeLocked ? "not-allowed" : "pointer",
                          fontFamily: "'Tajawal',sans-serif",
                          fontSize: 12,
                          fontWeight: 700,
                          background: hasTo ? `${accentColor}25` : "rgb(var(--fg) / 0.06)",
                          border: `1.5px solid ${hasTo ? accentColor : "rgb(var(--fg) / 0.12)"}`,
                          color: hasTo ? "var(--text)" : "rgb(var(--fg) / 0.4)",
                        }}
                      >
                        {hasTo
                          ? `إلى: ${formatSurahPoint(v.range.to)}`
                          : "🏁 إلى (سورة + آية)"}
                      </button>
                      {(hasFrom || hasTo || locked || v.score !== null) && (
                        <button
                          onClick={() => {
                            setItemValues((prev) => {
                              const next = { ...prev };
                              delete next[item.id];
                              return next;
                            });
                          }}
                          className="smooth-btn"
                          style={{ ...S.clearBtn, padding: "8px 10px", fontSize: 11 }}
                        >
                          ✕
                        </button>
                      )}
                    </div>
                    {(() => {
                      const tomorrow = item.id === "hifz" ? wirdTomorrowHifz : item.id === "murajaa" ? wirdTomorrowMura : null;
                      if (!tomorrow) return null;
                      return (
                        <div style={{ marginTop: 8, fontSize: 12, color: "rgb(var(--fg) / 0.6)", textAlign: "center" }}>
                          📅 ورد الغد: <b style={{ color: "var(--text)" }}>{wirdLabel(tomorrow)}</b> · {wirdAmountLabel(tomorrow)}
                        </div>
                      );
                    })()}
                    {!locked && (
                      <div style={{ display: "flex", gap: 6, marginTop: 8, alignItems: "center" }}>
                        <span
                          style={{
                            color: "rgb(var(--fg) / 0.45)",
                            fontSize: 11,
                            fontWeight: 700,
                            whiteSpace: "nowrap",
                          }}
                        >
                          النقاط:
                        </span>
                        {regItemRangePointsOptions(item.points).map((opt) => {
                          const selected = shownScore === opt;
                          return (
                            <button
                              key={opt}
                              type="button"
                              className="smooth-btn"
                              onClick={() =>
                                setItemValues((prev) => ({
                                  ...prev,
                                  [item.id]: { ...(prev[item.id] ?? emptyRegItemValue()), score: opt },
                                }))
                              }
                              style={{
                                flex: 1,
                                padding: "8px 4px",
                                borderRadius: 10,
                                cursor: "pointer",
                                fontFamily: "'Tajawal',sans-serif",
                                fontSize: 13,
                                fontWeight: 900,
                                background: selected
                                  ? "linear-gradient(180deg,#fbbf24,#d97706)"
                                  : "rgb(var(--fg) / 0.07)",
                                color: selected ? "#fff" : "rgb(var(--fg) / 0.55)",
                                border: `1.5px solid ${selected ? "#fbbf24" : "rgb(var(--fg) / 0.14)"}`,
                                boxShadow: selected
                                  ? "0 4px 14px rgba(245,158,11,0.4)"
                                  : "none",
                              }}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <OptionBtn
                      active={v.absent}
                      danger
                      accentColor={accentColor}
                      onClick={() =>
                        setItemValues((prev) => ({
                          ...prev,
                          [item.id]: {
                            ...(prev[item.id] ?? emptyRegItemValue()),
                            absent: !v.absent,
                            none: false,
                            score: null,
                          },
                        }))
                      }
                    >
                      ❌ لم يسمع
                    </OptionBtn>
                    {canBeNone && (
                      <OptionBtn
                        active={!!v.none}
                        accentColor={accentColor}
                        onClick={() =>
                          setItemValues((prev) => ({
                            ...prev,
                            [item.id]: {
                              ...(prev[item.id] ?? emptyRegItemValue()),
                              none: !v.none,
                              absent: false,
                              score: null,
                              range: emptySurahRange(),
                            },
                          }))
                        }
                      >
                        ➖ لا يوجد
                      </OptionBtn>
                    )}
                  </div>
                </div>
              );
            })}

            {/* ── Nurania Lesson Picker Modal ── */}
            {lessonPickerOpen && (
              <div style={{
                position: "fixed", inset: 0, zIndex: 2000,
                background: "rgba(0,0,0,0.82)",
                display: "flex", alignItems: "flex-end", justifyContent: "center",
              }}>
                <div style={{
                  background: "var(--sheet-2)",
                  border: "1.5px solid rgb(var(--fg) / 0.12)",
                  borderRadius: "24px 24px 0 0",
                  width: "100%", maxWidth: 430,
                  maxHeight: "85vh", display: "flex", flexDirection: "column",
                  padding: "20px 16px calc(30px + env(safe-area-inset-bottom, 0px))",
                  fontFamily: "'Tajawal',sans-serif",
                }}>
                  <div style={{ color: "var(--text)", fontWeight: 800, fontSize: 15, marginBottom: 12, textAlign: "center" }}>
                    🔤 اختر درس القاعدة النورانية
                  </div>

                  <input
                    autoFocus
                    type="text"
                    placeholder="ابحث عن درس..."
                    value={lessonSearch}
                    onChange={(e) => setLessonSearch(e.target.value)}
                    style={{ ...S.input, marginBottom: 10, fontSize: 14 }}
                  />

                  <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 5 }}>
                    {NURANIA_LESSONS.map((lesson, index) =>
                      lesson.includes(lessonSearch.trim()) ? (
                        <button
                          key={lesson}
                          type="button"
                          onClick={() => {
                            setNuraniaLesson(index);
                            setLessonPickerOpen(false);
                            setLessonSearch("");
                          }}
                          style={{
                            background: nuraniaLesson === index ? `${accentColor}33` : "rgb(var(--fg) / 0.06)",
                            border: nuraniaLesson === index
                              ? `1.5px solid ${accentColor}`
                              : "1.5px solid rgb(var(--fg) / 0.1)",
                            borderRadius: 10, padding: "10px 14px",
                            color: "var(--text)", fontFamily: "'Tajawal',sans-serif",
                            fontSize: 14, fontWeight: 700, cursor: "pointer",
                            display: "flex", justifyContent: "space-between", alignItems: "center",
                          }}
                        >
                          <span>{index + 1}. {lesson}</span>
                          {nuraniaLesson === index && <span>✓</span>}
                        </button>
                      ) : null
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setLessonPickerOpen(false);
                      setLessonSearch("");
                    }}
                    style={{
                      width: "100%", marginTop: 16, padding: "15px", borderRadius: 14, border: "none",
                      background: "rgb(var(--fg) / 0.08)", color: "rgb(var(--fg) / 0.6)",
                      fontFamily: "'Tajawal',sans-serif", fontSize: 15, fontWeight: 700, cursor: "pointer",
                    }}
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            )}

            {/* ── Tilawa Surah Picker Modal ── */}
            {tilawaPickerOpen && (
              <div style={{
                position: "fixed", inset: 0, zIndex: 2000,
                background: "rgba(0,0,0,0.82)",
                display: "flex", alignItems: "flex-end", justifyContent: "center",
              }}>
                <div style={{
                  background: "var(--sheet-2)",
                  border: "1.5px solid rgb(var(--fg) / 0.12)",
                  borderRadius: "24px 24px 0 0",
                  width: "100%", maxWidth: 430,
                  maxHeight: "85vh", display: "flex", flexDirection: "column",
                  padding: "20px 16px calc(30px + env(safe-area-inset-bottom, 0px))",
                  fontFamily: "'Tajawal',sans-serif",
                }}>
                  <div style={{ color: "var(--text)", fontWeight: 800, fontSize: 15, marginBottom: 12, textAlign: "center" }}>
                    📖 اختر سورة التلاوة
                  </div>

                  <input
                    autoFocus
                    type="text"
                    placeholder="ابحث عن سورة..."
                    value={surahSearch}
                    onChange={(e) => setSurahSearch(e.target.value)}
                    style={{ ...S.input, marginBottom: 10, fontSize: 14 }}
                  />

                  <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 5 }}>
                    {PICKER_SURAHS.map((s) =>
                      s.name.includes(surahSearch.trim()) ? (
                        <button
                          key={s.index}
                          type="button"
                          onClick={() => {
                            setTilawaSurah(s.index);
                            setTilawaFromAyah("");
                            setTilawaToAyah("");
                            setTilawaPickerOpen(false);
                            setSurahSearch("");
                          }}
                          style={{
                            background: tilawaSurah === s.index ? `${accentColor}33` : "rgb(var(--fg) / 0.06)",
                            border: tilawaSurah === s.index
                              ? `1.5px solid ${accentColor}`
                              : "1.5px solid rgb(var(--fg) / 0.1)",
                            borderRadius: 10, padding: "10px 14px",
                            color: "var(--text)", fontFamily: "'Tajawal',sans-serif",
                            fontSize: 14, fontWeight: 700, cursor: "pointer",
                            display: "flex", justifyContent: "space-between", alignItems: "center",
                          }}
                        >
                          <span>{s.index + 1}. {s.name}</span>
                          <span style={{ color: "rgb(var(--fg) / 0.45)", fontSize: 12 }}>
                            {tilawaSurah === s.index ? "✓" : `${s.ayahs} آية`}
                          </span>
                        </button>
                      ) : null
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setTilawaPickerOpen(false);
                      setSurahSearch("");
                    }}
                    style={{
                      width: "100%", marginTop: 16, padding: "15px", borderRadius: 14, border: "none",
                      background: "rgb(var(--fg) / 0.08)", color: "rgb(var(--fg) / 0.6)",
                      fontFamily: "'Tajawal',sans-serif", fontSize: 15, fontWeight: 700, cursor: "pointer",
                    }}
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            )}

            {/* ── Surah Picker Modal ── */}
            {(() => {
              const targetItem = pickerTarget ? regItems.find((item) => item.id === pickerTarget.itemId) : null;
              const isFrom = pickerTarget?.side === "from";
              const currentRange = pickerTarget
                ? (itemValues[pickerTarget.itemId]?.range ?? emptySurahRange())
                : emptySurahRange();
              const setRange = (updater: (prev: SurahRange) => SurahRange) =>
                setItemValues((prev) => {
                  if (!pickerTarget) return prev;
                  const base = prev[pickerTarget.itemId] ?? emptyRegItemValue();
                  return { ...prev, [pickerTarget.itemId]: { ...base, range: updater(base.range) } };
                });

              return (
                <SurahPickerModal
                  key={pickerTarget ? `${pickerTarget.itemId}-${pickerTarget.side}` : "closed"}
                  open={pickerTarget !== null}
                  title={`${targetItem?.label ?? "البند"} — ${isFrom ? "من" : "إلى"}`}
                  point={isFrom ? currentRange.from : currentRange.to}
                  accentColor={accentColor}
                  onSelectSurah={(surahIndex) =>
                    setRange((prev) =>
                      isFrom
                        ? { ...prev, from: { surahIndex, ayah: null }, to: { surahIndex, ayah: null } }
                        : { ...prev, to: { surahIndex, ayah: null } },
                    )
                  }
                  onAyahChange={(ayah) =>
                    setRange((prev) =>
                      isFrom
                        ? { ...prev, from: { ...prev.from, ayah } }
                        : { ...prev, to: { ...prev.to, ayah } },
                    )
                  }
                  onClearPoint={() =>
                    setRange((prev) =>
                      isFrom
                        ? { ...prev, from: emptySurahPoint(), to: emptySurahPoint() }
                        : { ...prev, to: emptySurahPoint() },
                    )
                  }
                  onClose={() => setPickerTarget(null)}
                  onConfirm={() => {
                    if (!pickerTarget) return;
                    // بعد تأكيد «من» ننتقل تلقائياً إلى «إلى» لنفس البند،
                    // فلا يحتاج المعلم إلى إغلاق النافذة والضغط على زر «إلى» يدوياً.
                    if (isFrom) {
                      setPickerTarget({ itemId: pickerTarget.itemId, side: "to" });
                      return;
                    }
                    setPickerTarget(null);
                  }}
                  confirmLabel={isFrom ? "التالي: اختر «إلى»" : "✔ تأكيد"}
                />
              );
            })()}

            {isFirstCircle && firstCircleTrack === "nurania" && (
              <div style={{ marginBottom: 16 }}>
                <label style={S.label}>🔤 درس القاعدة النورانية</label>
                <button
                  type="button"
                  onClick={() => {
                    if (firstCircleScoreValue !== "absent") {
                      setLessonSearch("");
                      setLessonPickerOpen(true);
                    }
                  }}
                  disabled={firstCircleScoreValue === "absent"}
                  style={{
                    ...S.input,
                    cursor: firstCircleScoreValue === "absent" ? "not-allowed" : "pointer",
                    opacity: firstCircleScoreValue === "absent" ? 0.55 : 1,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    textAlign: "right",
                    color: nuraniaLesson === null ? "rgb(var(--fg) / 0.45)" : "#fff",
                  }}
                >
                  <span>{nuraniaLesson === null ? "اختر الدرس" : NURANIA_LESSONS[nuraniaLesson]}</span>
                  <span style={{ opacity: 0.6 }}>⌄</span>
                </button>

                <label style={S.label}>✍️ الجزء المقروء من الدرس</label>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 12 }}>
                  <input
                    type="text"
                    value={nuraniaFromText}
                    onChange={(e) => setNuraniaFromText(e.target.value)}
                    placeholder="من"
                    disabled={firstCircleScoreValue === "absent"}
                    style={{ ...S.input, marginBottom: 0, opacity: firstCircleScoreValue === "absent" ? 0.55 : 1 }}
                  />
                  <input
                    type="text"
                    value={nuraniaToText}
                    onChange={(e) => setNuraniaToText(e.target.value)}
                    placeholder="إلى"
                    disabled={firstCircleScoreValue === "absent"}
                    style={{ ...S.input, marginBottom: 0, opacity: firstCircleScoreValue === "absent" ? 0.55 : 1 }}
                  />
                </div>

                <label style={S.label}>⭐ تقييم القاعدة النورانية <span style={S.hint}>(30 تحسب 60 نقطة)</span></label>
                <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
                  {MEM_OPTIONS.map((opt, idx) => {
                    const value: FirstCircleScore = opt === null ? "absent" : opt;
                    return (
                      <OptionBtn
                        key={idx}
                        active={firstCircleScoreValue === value}
                        danger={opt === null}
                        accentColor={accentColor}
                        onClick={() => {
                          const next = firstCircleScoreValue === value ? null : value;
                          setFirstCircleScoreValue(next);
                          if (next === "absent") {
                            setNuraniaLesson(null);
                            setLessonPickerOpen(false);
                            setLessonSearch("");
                            setNuraniaFromText("");
                            setNuraniaToText("");
                          }
                        }}
                      >
                        {opt === null ? "❌ لم يسمع" : `${opt} = ${opt * 2} نقطة`}
                      </OptionBtn>
                    );
                  })}
                </div>
              </div>
            )}

            {isFirstCircle && firstCircleTrack === "tilawa" && (
              <div style={{ marginBottom: 16 }}>
                <label style={S.label}>📖 سورة التلاوة</label>
                <button
                  type="button"
                  onClick={() => {
                    if (firstCircleScoreValue !== "absent") {
                      setSurahSearch("");
                      setTilawaPickerOpen(true);
                    }
                  }}
                  disabled={firstCircleScoreValue === "absent"}
                  style={{
                    ...S.input,
                    cursor: firstCircleScoreValue === "absent" ? "not-allowed" : "pointer",
                    opacity: firstCircleScoreValue === "absent" ? 0.55 : 1,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    textAlign: "right",
                    color: tilawaSurah === null ? "rgb(var(--fg) / 0.45)" : "#fff",
                  }}
                >
                  <span>{tilawaSurah === null ? "اختر السورة" : SURAHS[tilawaSurah]?.name}</span>
                  <span style={{ opacity: 0.6 }}>⌄</span>
                </button>

                <label style={S.label}>
                  🔢 الآيات من وإلى
                  {tilawaSurah !== null && (
                    <span style={S.hint}> (السورة {SURAHS[tilawaSurah]?.ayahs || 0} آية)</span>
                  )}
                </label>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 12 }}>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={tilawaSurah !== null ? SURAHS[tilawaSurah]?.ayahs : undefined}
                    value={tilawaFromAyah}
                    onChange={(e) => setTilawaFromAyah(e.target.value)}
                    placeholder="من آية"
                    disabled={firstCircleScoreValue === "absent" || tilawaSurah === null}
                    style={{ ...S.input, marginBottom: 0, opacity: firstCircleScoreValue === "absent" || tilawaSurah === null ? 0.55 : 1 }}
                  />
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={tilawaSurah !== null ? SURAHS[tilawaSurah]?.ayahs : undefined}
                    value={tilawaToAyah}
                    onChange={(e) => setTilawaToAyah(e.target.value)}
                    placeholder="إلى آية"
                    disabled={firstCircleScoreValue === "absent" || tilawaSurah === null}
                    style={{ ...S.input, marginBottom: 0, opacity: firstCircleScoreValue === "absent" || tilawaSurah === null ? 0.55 : 1 }}
                  />
                </div>

                <label style={S.label}>⭐ تقييم التلاوة <span style={S.hint}>(30 تحسب 60 نقطة)</span></label>
                <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
                  {MEM_OPTIONS.map((opt, idx) => {
                    const value: FirstCircleScore = opt === null ? "absent" : opt;
                    return (
                      <OptionBtn
                        key={idx}
                        active={firstCircleScoreValue === value}
                        danger={opt === null}
                        accentColor={accentColor}
                        onClick={() => {
                          const next = firstCircleScoreValue === value ? null : value;
                          setFirstCircleScoreValue(next);
                          if (next === "absent") {
                            setTilawaSurah(null);
                            setTilawaPickerOpen(false);
                            setSurahSearch("");
                            setTilawaFromAyah("");
                            setTilawaToAyah("");
                          }
                        }}
                      >
                        {opt === null ? "❌ لم يسمع" : `${opt} = ${opt * 2} نقطة`}
                      </OptionBtn>
                    );
                  })}
                </div>
              </div>
            )}


            {/* Points summary */}
            {hasRegistrationData && (
              <div
                style={{
                  background: "rgb(var(--fg) / 0.05)",
                  border: "1px solid rgb(var(--fg) / 0.1)",
                  borderRadius: 14,
                  padding: "14px 16px",
                  marginBottom: 16,
                }}
              >
                {(
                  [
                    // الحضور تلقائي لكل تسجيل — يظهر دائماً في الملخص.
                    [
                      `${ATTENDANCE_LABEL} (تلقائي)`,
                      `+${ATTENDANCE_POINTS}`,
                    ] as [string, string],
                    usesFirstCircleSpecialTrack && firstCircleScoreValue !== null && [
                      firstCircleTrack === "nurania" ? "🔤 القاعدة النورانية" : "📖 التلاوة",
                      firstCircleScoreValue === "absent" ? "لم يسمع" : `+${specialTrackPoints}`,
                    ],
                    ...regItems
                      .filter((item) => !usesFirstCircleSpecialTrack || item.type !== "range")
                      .map((item) => {
                        const summary = regItemSummaryText(item, effectiveItemValues[item.id]);
                        return summary ? [summary.label, summary.value] : null;
                      }),
                  ] as (false | [string, string] | null)[]
                )
                  .filter(Boolean)
                  .map((row) => {
                    const [l, v] = row as [string, string];
                    return (
                      <div
                        key={l}
                        style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}
                      >
                        <span style={{ color: "rgb(var(--fg) / 0.45)", fontSize: 12 }}>{l}</span>
                        <span
                          style={{
                            color:
                              v.startsWith("+")
                                ? "#4ade80"
                                : v === "لم يسمع"
                                ? "#f87171"
                                : "#fff",
                            fontSize: 12,
                            fontWeight: 700,
                          }}
                        >
                          {v}
                        </span>
                      </div>
                    );
                  })}
                <div
                  style={{
                    height: 1,
                    background: "rgb(var(--fg) / 0.1)",
                    margin: "10px 0",
                  }}
                />
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <span style={{ color: "rgb(var(--fg) / 0.7)", fontSize: 14, fontWeight: 700 }}>
                    يُضاف الآن
                  </span>
                  <span
                    style={{
                      color: "var(--gold)",
                      fontSize: 26,
                      fontWeight: 900,
                      textShadow: "0 0 20px rgba(253,224,71,0.6)",
                    }}
                  >
                    {preview} نقطة
                  </span>
                </div>
              </div>
            )}

            {/* Submit button — ثابت أسفل الشاشة فوق شريط التنقل */}
            <div
              style={{
                position: "sticky",
                bottom: "calc(76px + env(safe-area-inset-bottom, 0px))",
                zIndex: 30,
                paddingTop: 10,
                background: "linear-gradient(180deg, transparent, var(--surface) 40%)",
              }}
            >
            <button
              onClick={handleSubmit}
              disabled={!canSubmit}
              className={canSubmit ? "smooth-btn btn-shine" : "smooth-btn"}
              style={{
                width: "100%",
                padding: "18px",
                borderRadius: 18,
                border: "none",
                position: "relative",
                overflow: "hidden",
                fontFamily: "'Tajawal',sans-serif",
                fontSize: 16,
                fontWeight: 900,
                cursor: canSubmit ? "pointer" : "not-allowed",
                background: canSubmit
                  ? `linear-gradient(180deg, ${accentColor}, ${accentColor}bb)`
                  : "var(--surface-2)",
                color: canSubmit ? "#fff" : "rgb(var(--fg) / 0.45)",
                boxShadow: canSubmit
                  ? `0 6px 24px ${accentColor}66, inset 0 1px 0 rgba(255,255,255,0.3)`
                  : "none",
              }}
            >
              {sending
                ? "⏳ جارٍ الإرسال..."
                : canSubmit
                ? `➕ تسجيل (${preview} نقطة)`
                : "اختر طالباً وبنداً على الأقل"}
            </button>
            </div>
          </div>
        )}

        {/* Prompt to select a team/student */}
        {!quickMode && !studentName && (
          <div
            style={{
              textAlign: "center",
              color: "rgb(var(--fg) / 0.3)",
              fontSize: 13,
              fontWeight: 600,
              padding: "10px 0",
            }}
          >
            👆 اختر الفصل ثم الطالب للبدء
          </div>
        )}
      </div>
      </>
      )}

      {/* ── شريط التنقل السفلي ── */}
      <nav style={S.bottomNav} aria-label="التنقل">
        {([
          { key: "register", label: "التسجيل", icon: "✏️", onClick: () => setTab("register"), on: tab === "register" },
          { key: "history", label: "التسجيلات", icon: "🗂️", onClick: () => setHistoryModalOpen(true), on: historyModalOpen },
          { key: "board", label: "اللوحة", icon: "🏆", onClick: () => setTab("board"), on: tab === "board" },
        ]).map((item) => (
          <button
            key={item.key}
            onClick={item.onClick}
            aria-current={item.on ? "page" : undefined}
            style={{
              flex: 1,
              minHeight: 52,
              border: "none",
              background: "transparent",
              cursor: "pointer",
              fontFamily: "'Tajawal',sans-serif",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 2,
              color: item.on ? "var(--primary)" : "rgb(var(--fg) / 0.55)",
              fontSize: 12,
              fontWeight: 800,
            }}
          >
            <span style={{ fontSize: 19, filter: item.on ? "none" : "grayscale(0.6)" }}>{item.icon}</span>
            {item.label}
          </button>
        ))}
      </nav>
    </div>
  );
}

// ── الورد المقترح: تحويل سجل الشيت ونصوص العرض ─────────────────────────────
type WirdHistoryRecord = {
  date: string;
  hudur?: string;
  hifzFrom?: string;
  hifzTo?: string;
  hifzScore?: string;
  muraFrom?: string;
  muraTo?: string;
  muraScore?: string;
};

const WIRD_CACHE_KEY = "sailor-race:wird-history-v1:";

function surahPointToWird(point: SurahPoint): WirdPoint | null {
  return point.surahIndex === null ? null : { surahIndex: point.surahIndex, ayah: point.ayah ?? null };
}

// سمّع فعلاً = حاضر، والدرجة رقم أكبر من صفر (ليس «لم يسمع» ولا «لا يوجد»).
function recitedScore(score: unknown): boolean {
  const n = Number(score);
  return Number.isFinite(n) && n > 0;
}

function toWirdStudents(raw: Record<string, WirdHistoryRecord[]>): Record<string, WirdDay[]> {
  const out: Record<string, WirdDay[]> = {};
  Object.entries(raw).forEach(([name, records]) => {
    out[normalizeStudentName(name)] = (records || []).map((r) => {
      const present = String(r.hudur || "").trim() !== "غائب";
      const noHifz = String(r.hifzFrom || "").trim() === "لا يوجد";
      return {
        date: String(r.date || ""),
        hifzTo: noHifz ? null : surahPointToWird(parseSurahPoint(r.hifzTo)),
        hifzOk: present && !noHifz && recitedScore(r.hifzScore),
        muraFrom: surahPointToWird(parseSurahPoint(r.muraFrom)),
        muraTo: surahPointToWird(parseSurahPoint(r.muraTo)),
        muraOk: present && recitedScore(r.muraScore),
      };
    });
  });
  return out;
}

function readCachedWird(teamId: string): Record<string, WirdDay[]> {
  if (!teamId) return {};
  try {
    return JSON.parse(localStorage.getItem(WIRD_CACHE_KEY + teamId) || "{}");
  } catch {
    return {};
  }
}

function writeCachedWird(teamId: string, students: Record<string, WirdDay[]>) {
  try {
    localStorage.setItem(WIRD_CACHE_KEY + teamId, JSON.stringify(students));
  } catch {
    // التخزين المحلي اختياري
  }
}

// «الانفطار 1–13» أو «الملك – القلم» أو «النبأ 1 – عبس 10».
function wirdLabel(w: WirdSuggestion): string {
  const fromName = SURAHS[w.from.surahIndex]?.name ?? "";
  const toName = SURAHS[w.to.surahIndex]?.name ?? "";
  if (w.from.ayah === null && w.to.ayah === null) {
    return w.from.surahIndex === w.to.surahIndex ? fromName : `${fromName} – ${toName}`;
  }
  if (w.from.surahIndex === w.to.surahIndex) return `${fromName} ${w.from.ayah ?? 1}–${w.to.ayah ?? ""}`;
  return `${fromName} ${w.from.ayah ?? 1} – ${toName} ${w.to.ayah ?? ""}`;
}

function wirdAmountLabel(w: WirdSuggestion): string {
  const n = w.amount;
  if (w.unit === "lines") {
    if (n === 1) return "سطر جديد";
    if (n === 2) return "سطران جديدان";
    return n <= 10 ? `${n} أسطر جديدة` : `${n} سطراً جديداً`;
  }
  if (n === 1) return "وجه";
  if (n === 2) return "وجهان";
  return Number.isInteger(n) && n <= 10 ? `${n} أوجه` : `${n} وجه`;
}

// اسم يظهر في بطاقة الإعلان على شاشة العرض بدل اسم الطالب في التسجيل السريع.
const QUICK_TEAM_LABEL = "⚡ نقاط للحلقة";

// ── بونص الحضور الكامل ────────────────────────────────────────────────────
// القيمة الفعلية يضيفها السيرفر (FULL_ATTENDANCE_BONUS في server.ts)؛ هذه للعرض فقط.
const FULL_ATTENDANCE_BONUS = 100;
const FULL_ATTENDANCE_KEY = "sailor-race:full-attendance-v1";

// يرجع true أول مرة فقط لكل حلقة في اليوم على هذا الجهاز، حتى لا تتكرر رسالة التهنئة.
function markFullAttendanceCelebrated(teamId: string, date: string): boolean {
  const key = `${teamId}|${date}`;
  try {
    const seen: string[] = JSON.parse(localStorage.getItem(FULL_ATTENDANCE_KEY) || "[]");
    if (seen.includes(key)) return false;
    localStorage.setItem(FULL_ATTENDANCE_KEY, JSON.stringify([...seen.slice(-30), key]));
  } catch {
    // التخزين المحلي اختياري
  }
  return true;
}

// ── الثيم والمكوّنات الصغيرة للتصميم الجديد ─────────────────────────────
const THEME_KEY = "sailor-race:theme";

function readStoredTheme(): "dark" | "light" {
  try {
    return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function applyTheme(theme: "dark" | "light") {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // التخزين المحلي اختياري
  }
}

// «الإثنين 12/10» بتوقيت السعودية وبنفس منطق اليوم الدراسي (يبدأ 6 صباحاً).
function todayLabel(): string {
  const [y, m, d] = getRiyadhDateISO().split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const weekday = new Intl.DateTimeFormat("ar-SA", { weekday: "long", timeZone: "UTC" }).format(date);
  return `${weekday} ${d}/${m}`;
}

function StepLabel({ n, meta, children }: { n: number; meta?: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, fontSize: 15, fontWeight: 800, color: "var(--text)" }}>
      <span
        style={{
          width: 24,
          height: 24,
          borderRadius: "50%",
          background: "var(--primary)",
          color: "#fff",
          fontSize: 13,
          fontWeight: 900,
          display: "grid",
          placeItems: "center",
          flex: "none",
        }}
      >
        {n}
      </span>
      {children}
      {meta && (
        <span style={{ marginInlineStart: "auto", color: "rgb(var(--fg) / 0.55)", fontSize: 12, fontWeight: 700 }}>{meta}</span>
      )}
    </div>
  );
}

function SettingsRow({
  icon,
  title,
  sub,
  onClick,
  danger = false,
  trailing,
}: {
  icon: string;
  title: string;
  sub?: string;
  onClick: () => void;
  danger?: boolean;
  trailing?: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      style={{
        width: "100%",
        minHeight: 58,
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "8px 12px",
        marginBottom: 8,
        borderRadius: 14,
        border: "none",
        cursor: "pointer",
        textAlign: "right",
        fontFamily: "'Tajawal',sans-serif",
        background: danger ? "transparent" : "rgb(var(--fg) / 0.06)",
        color: "var(--text)",
      }}
    >
      <span
        style={{
          width: 38,
          height: 38,
          flex: "none",
          borderRadius: 11,
          display: "grid",
          placeItems: "center",
          fontSize: 18,
          background: danger ? "rgba(239,68,68,0.14)" : "rgba(34,195,181,0.14)",
        }}
      >
        {icon}
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 15, fontWeight: 800, color: danger ? "var(--danger-text)" : "var(--text)" }}>{title}</span>
        {sub && <span style={{ display: "block", fontSize: 12, color: "rgb(var(--fg) / 0.55)" }}>{sub}</span>}
      </span>
      {trailing ?? <span aria-hidden="true" style={{ color: "rgb(var(--fg) / 0.4)", fontSize: 18 }}>‹</span>}
    </button>
  );
}

// ── Styles ──────────────────────────────────────────────────────────────
const S: Record<string, React.CSSProperties> = {
  page: {
    minHeight: "100vh",
    background: "var(--page-bg)",
    color: "var(--text)",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    padding: "calc(14px + env(safe-area-inset-top, 0px)) 14px calc(110px + env(safe-area-inset-bottom, 0px))",
    fontFamily: "'Tajawal',sans-serif",
    direction: "rtl",
    overflowY: "auto",
    WebkitOverflowScrolling: "touch",
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    color: "var(--text)",
    fontSize: 20,
    fontWeight: 900,
    marginBottom: 20,
    letterSpacing: 1,
    width: "100%",
    maxWidth: 430,
  },
  topBar: {
    width: "100%",
    maxWidth: 430,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    marginBottom: 10,
  },
  iconBtn: {
    width: 44,
    height: 44,
    flex: "none",
    borderRadius: 14,
    border: "1px solid rgb(var(--fg) / 0.12)",
    background: "var(--surface)",
    color: "var(--text)",
    display: "grid",
    placeItems: "center",
    cursor: "pointer",
    fontSize: 16,
    fontFamily: "'Tajawal',sans-serif",
  },
  sheetLabel: {
    color: "rgb(var(--fg) / 0.55)",
    fontSize: 12,
    fontWeight: 800,
    margin: "4px 0 8px",
  },
  bottomNav: {
    position: "fixed",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 900,
    display: "flex",
    justifyContent: "center",
    background: "var(--nav-bg)",
    borderTop: "1px solid rgb(var(--fg) / 0.1)",
    padding: "6px 10px calc(8px + env(safe-area-inset-bottom, 0px))",
    direction: "rtl",
  },
  card: {
    background: "var(--surface)",
    border: "1px solid rgb(var(--fg) / 0.09)",
    borderRadius: 20,
    padding: "18px 14px",
    width: "100%",
    maxWidth: 430,
    backdropFilter: "blur(12px)",
    marginBottom: 12,
    boxSizing: "border-box" as const,
  },
  label: {
    display: "block",
    color: "rgb(var(--fg) / 0.6)",
    fontSize: 12,
    fontWeight: 700,
    letterSpacing: 1.2,
    marginBottom: 8,
  },
  input: {
    width: "100%",
    background: "var(--input-bg)",
    border: "1.5px solid rgb(var(--fg) / 0.1)",
    borderRadius: 14,
    color: "var(--text)",
    fontSize: 16,
    padding: "15px 16px",
    marginBottom: 16,
    outline: "none",
    fontFamily: "'Tajawal',sans-serif",
    boxSizing: "border-box" as const,
    transition: "border-color 0.2s",
    WebkitAppearance: "none",
  },
  sectionTitle: {
    color: "rgb(var(--fg) / 0.5)",
    fontSize: 11,
    fontWeight: 700,
    letterSpacing: 1.2,
    marginBottom: 10,
  },
  hint: {
    color: "rgb(var(--fg) / 0.45)",
    fontSize: 11,
    fontWeight: 400,
    marginRight: 6,
  },
  badge: {
    background: "rgba(99,102,241,0.25)",
    color: "var(--accent-text)",
    fontSize: 10,
    fontWeight: 700,
    borderRadius: 8,
    padding: "2px 7px",
    marginRight: 6,
  },
  clearBtn: {
    padding: "10px 12px",
    borderRadius: 999,
    border: "1px solid rgb(var(--fg) / 0.12)",
    background: "rgb(var(--fg) / 0.06)",
    color: "rgb(var(--fg) / 0.45)",
    fontSize: 11,
    cursor: "pointer",
    fontFamily: "'Tajawal',sans-serif",
    transition: "all 0.18s",
  },
};
// ═══════════════════════════════════════════════════════════════════════
//  إدارة الحلقة: إضافة/حذف طلاب مباشرة من الموقع (تُكتب في الشيت والتقرير)
// ═══════════════════════════════════════════════════════════════════════

type ShowToastFn = (msg: string, ok?: boolean) => void;

function RosterManager({
  open,
  onClose,
  schoolClasses,
  onClassesRefresh,
  showToast,
}: {
  open: boolean;
  onClose: () => void;
  schoolClasses: SchoolClass[];
  onClassesRefresh: () => void;
  showToast: ShowToastFn;
}) {
  const [teamId, setTeamId] = useState("");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  // وضع إضافة مجموعة طلاب: قائمة حقول، اسم في كل سطر، تُضاف كلها مرة واحدة.
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkNames, setBulkNames] = useState<string[]>([""]);

  useEffect(() => {
    if (open) {
      setConfirmRemove(null);
      setBulkNames([""]);
      if (!teamId && schoolClasses.length > 0) setTeamId(schoolClasses[0].classId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const modeBtnStyle = (selected: boolean): React.CSSProperties => ({
    flex: 1,
    padding: "9px 10px",
    borderRadius: 12,
    border: `1.5px solid ${selected ? "#818cf8" : "rgb(var(--fg) / 0.12)"}`,
    background: selected ? "rgba(129,140,248,0.22)" : "rgb(var(--fg) / 0.05)",
    color: selected ? "var(--text)" : "rgb(var(--fg) / 0.5)",
    fontSize: 12,
    fontWeight: 800,
    cursor: "pointer",
  });

  const currentClass = schoolClasses.find((c) => c.classId === teamId) || null;

  if (!open) return null;

  // عمليات الكتابة تُعيد بناء تقرير الحلقة قبل الرد، لذلك نمنحها مهلة أطول.
  const callAction = (action: string, params: Record<string, string>) =>
    callAppsScriptJsonp(APPS_SCRIPT_URL, action, params, SHEET_WRITE_TIMEOUT_MS);

  // نقرأ أسماء الحلقة مباشرة من الشيت للتحقق من نتيجة عملية كتابة
  // تأخر ردها أو فشلت، حتى لا نُعرض رسالة خطأ والعملية نجحت فعلاً.
  const namesInRoster = async (): Promise<string[] | null> => {
    try {
      const classes = await loadClassesFromSheets(APPS_SCRIPT_URL);
      const target = classes.find((c) => c.classId === teamId);
      return target ? target.students : null;
    } catch {
      return null;
    }
  };

  const handleAdd = async () => {
    const name = newName.trim().replace(/\s+/g, " ");
    if (!teamId) {
      showToast("❌ اختر الحلقة أولاً", false);
      return;
    }
    if (!name) {
      showToast("❌ اكتب اسم الطالب", false);
      return;
    }
    setBusy(true);
    try {
      const result = await callAction("addStudent", { teamId, studentName: name });
      if (result?.status === "error") throw new Error(result.message || "تعذر إضافة الطالب");
      if (result?.status === "exists") {
        showToast("ℹ️ " + (result.message || "الطالب موجود مسبقاً"), false);
      } else {
        showToast("✅ " + (result.message || "تمت إضافة الطالب وتحديث تقرير الحلقة"));
      }
      setNewName("");
      onClassesRefresh();
    } catch (e: any) {
      const roster = await namesInRoster();
      if (roster?.includes(name)) {
        showToast("✅ تمت إضافة الطالب (تأخر رد Google Sheets فقط)");
        setNewName("");
        onClassesRefresh();
      } else {
        showToast("❌ " + (e?.message ?? "خطأ"), false);
      }
    }
    setBusy(false);
  };

  const handleAddBulk = async () => {
    if (!teamId) {
      showToast("❌ اختر الحلقة أولاً", false);
      return;
    }
    const names = bulkNames.map((n) => n.trim().replace(/\s+/g, " ")).filter(Boolean);
    if (!names.length) {
      showToast("❌ اكتب اسم طالب واحداً على الأقل", false);
      return;
    }
    setBusy(true);
    try {
      const result = await callAction("addStudents", { teamId, names: JSON.stringify(names) });
      if (result?.status === "error") throw new Error(result.message || "تعذر إضافة الطلاب");
      showToast("✅ " + (result.message || "تمت إضافة الطلاب وتحديث تقرير الحلقة"));
      setBulkNames([""]);
      onClassesRefresh();
    } catch (e: any) {
      // الأسماء تُكتب أولاً في الشيت، ثم يُبنى التقرير؛ فقد ينتهي الوقت
      // وتكون الإضافة قد نجحت. نتحقق من الشيت قبل إعلان أي فشل.
      const roster = await namesInRoster();
      const added = roster ? names.filter((n) => roster.includes(n)) : [];
      if (roster && added.length === names.length) {
        showToast("✅ تمت إضافة الطلاب وتحديث التقرير (تأخر رد Google Sheets فقط)");
        setBulkNames([""]);
        onClassesRefresh();
      } else if (added.length > 0) {
        showToast(`⚠️ تمت إضافة ${added.length} من ${names.length}؛ البقية أعد إضافتها`, false);
        setBulkNames(bulkNames.filter((n) => !added.includes(n.trim().replace(/\s+/g, " "))));
        onClassesRefresh();
      } else {
        showToast("❌ " + (e?.message ?? "خطأ"), false);
      }
    }
    setBusy(false);
  };

  const handleRemove = async (name: string) => {
    if (!teamId) return;
    setBusy(true);
    try {
      const result = await callAction("removeStudent", { teamId, studentName: name });
      if (result?.status === "error") throw new Error(result.message || "تعذر حذف الطالب");
      showToast("🗑️ " + (result.message || "تم حذف الطالب من الحلقة والتقرير"));
      setConfirmRemove(null);
      onClassesRefresh();
    } catch (e: any) {
      // الحذف أيضاً يعيد بناء التقرير، فقد يتأخر الرد بعد نجاح الحذف.
      const roster = await namesInRoster();
      if (roster && !roster.includes(name)) {
        showToast("🗑️ تم حذف الطالب من الحلقة والتقرير (تأخر رد Google Sheets فقط)");
        setConfirmRemove(null);
        onClassesRefresh();
      } else {
        showToast("❌ " + (e?.message ?? "خطأ"), false);
      }
    }
    setBusy(false);
  };

  const chipStyle = (selected: boolean, c: SchoolClass): React.CSSProperties => ({
    padding: "9px 13px",
    borderRadius: 12,
    border: `1.5px solid ${selected ? classColorBySlot(c.slot) : "rgb(var(--fg) / 0.12)"}`,
    background: selected ? `${classColorBySlot(c.slot)}33` : "rgb(var(--fg) / 0.05)",
    color: selected ? "var(--text)" : "rgb(var(--fg) / 0.55)",
    fontSize: 12,
    fontWeight: 800,
    cursor: "pointer",
  });

  return createPortal(
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1200,
        background: "rgba(0,0,0,0.78)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          background: "var(--sheet)",
          border: "1.5px solid rgba(129,140,248,0.4)",
          borderRadius: "22px 22px 0 0",
          width: "100%",
          maxWidth: 430,
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          // النافذة نفسها هي منطقة التمرير: بدون ذلك يدفع النموذج الطويل القائمة خارج الشاشة
          overflowY: "auto",
          overflowX: "hidden",
          overscrollBehavior: "contain",
          // الحشوة العلوية على الرأس نفسه حتى يلتصق بأعلى النافذة عند التمرير دون فراغ
          padding: "0 16px calc(30px + env(safe-area-inset-bottom, 0px))",
          fontFamily: "'Tajawal',sans-serif",
          boxSizing: "border-box" as const,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            // رأس ثابت: يبقى زر الإغلاق ظاهراً أثناء التمرير، والخلفية تغطي ما يمر تحته
            position: "sticky",
            top: 0,
            zIndex: 2,
            background: "var(--sheet)",
            margin: "0 -16px 12px",
            padding: "18px 16px 12px",
          }}
        >
          <div style={{ color: "var(--text)", fontWeight: 900, fontSize: 16 }}>👥 إدارة الحلقة</div>
          <button onClick={onClose} className="smooth-btn" style={{ ...S.clearBtn, fontSize: 12 }}>
            ✕ إغلاق
          </button>
        </div>

        <label style={S.label}>اختر الحلقة</label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 16 }}>
          {schoolClasses.map((c) => (
            <button
              key={c.classId}
              onClick={() => {
                setTeamId(c.classId);
                setConfirmRemove(null);
              }}
              className="smooth-btn"
              style={chipStyle(teamId === c.classId, c)}
            >
              {c.name}
            </button>
          ))}
          {schoolClasses.length === 0 && (
            <div style={{ color: "var(--danger-text)", fontSize: 12 }}>
              ⚠️ لا توجد حلقات محمّلة — تأكد من الاتصال ثم أعد فتح النافذة
            </div>
          )}
        </div>

        {currentClass && (
          <>
            <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
              <button onClick={() => setBulkMode(false)} className="smooth-btn" style={modeBtnStyle(!bulkMode)}>
                ➕ طالب واحد
              </button>
              <button
                onClick={() => {
                  setBulkMode(true);
                  setBulkNames((prev) => (prev.length ? prev : [""]));
                }}
                className="smooth-btn"
                style={modeBtnStyle(bulkMode)}
              >
                ➕➕ مجموعة طلاب
              </button>
            </div>

            {!bulkMode ? (
              <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleAdd();
                  }}
                  placeholder="اسم الطالب الجديد"
                  style={{ ...S.input, marginBottom: 0, flex: 1 }}
                />
                <button
                  onClick={handleAdd}
                  disabled={busy || !newName.trim()}
                  className="smooth-btn"
                  style={{
                    padding: "0 18px",
                    borderRadius: 14,
                    border: "none",
                    background: busy || !newName.trim() ? "rgb(var(--fg) / 0.08)" : "linear-gradient(180deg,#22c55e,#15803d)",
                    color: busy || !newName.trim() ? "rgb(var(--fg) / 0.35)" : "#fff",
                    fontSize: 13,
                    fontWeight: 900,
                    cursor: busy || !newName.trim() ? "not-allowed" : "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {busy ? "⏳" : "➕ إضافة"}
                </button>
              </div>
            ) : (
              <div style={{ marginBottom: 16 }}>
                <div style={{ color: "rgb(var(--fg) / 0.4)", fontSize: 11, fontWeight: 700, marginBottom: 6 }}>
                  اكتب اسم الطالب في كل سطر — تُضاف كلها مرة واحدة
                </div>
                {bulkNames.map((name, idx) => (
                  <div key={idx} style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6 }}>
                    <span style={{ color: "rgb(var(--fg) / 0.35)", fontSize: 11, fontWeight: 800, width: 16, textAlign: "center" }}>
                      {idx + 1}
                    </span>
                    <input
                      value={name}
                      onChange={(e) => setBulkNames((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          setBulkNames((prev) => [...prev.slice(0, idx + 1), "", ...prev.slice(idx + 1)]);
                        }
                      }}
                      placeholder={`اسم الطالب ${idx + 1}`}
                      style={{ ...S.input, marginBottom: 0, flex: 1 }}
                    />
                    {bulkNames.length > 1 && (
                      <button
                        onClick={() => setBulkNames((prev) => prev.filter((_, i) => i !== idx))}
                        className="smooth-btn"
                        style={{ ...S.clearBtn, fontSize: 11, padding: "7px 10px" }}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ))}
                <button
                  onClick={() => setBulkNames((prev) => [...prev, ""])}
                  className="smooth-btn"
                  style={{
                    width: "100%",
                    padding: "9px",
                    borderRadius: 12,
                    border: "1px dashed rgba(129,140,248,0.45)",
                    background: "rgba(129,140,248,0.08)",
                    color: "var(--accent-text)",
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: "pointer",
                    marginBottom: 8,
                  }}
                >
                  ➕ سطر جديد
                </button>
                <button
                  onClick={handleAddBulk}
                  disabled={busy || !bulkNames.some((n) => n.trim())}
                  className="smooth-btn"
                  style={{
                    width: "100%",
                    padding: "12px",
                    borderRadius: 14,
                    border: "none",
                    background:
                      busy || !bulkNames.some((n) => n.trim())
                        ? "rgb(var(--fg) / 0.08)"
                        : "linear-gradient(180deg,#22c55e,#15803d)",
                    color: busy || !bulkNames.some((n) => n.trim()) ? "rgb(var(--fg) / 0.35)" : "#fff",
                    fontSize: 13,
                    fontWeight: 900,
                    cursor: busy || !bulkNames.some((n) => n.trim()) ? "not-allowed" : "pointer",
                  }}
                >
                  {busy ? "⏳ جارٍ الإضافة..." : `➕ إضافة الكل (${bulkNames.filter((n) => n.trim()).length})`}
                </button>
              </div>
            )}

            <label style={S.label}>الطلاب ({currentClass.students.length})</label>
            <div>
              {currentClass.students.length === 0 && (
                <div style={{ color: "rgb(var(--fg) / 0.35)", fontSize: 12, textAlign: "center", padding: 18 }}>
                  لا يوجد طلاب بعد — أضف أول طالب من الأعلى
                </div>
              )}
              {currentClass.students.map((name) => (
                <div
                  key={name}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "10px 12px",
                    borderRadius: 12,
                    border: "1px solid rgb(var(--fg) / 0.08)",
                    background: "rgb(var(--fg) / 0.04)",
                    marginBottom: 6,
                  }}
                >
                  <span style={{ color: "rgb(var(--fg) / 0.85)", fontSize: 13, fontWeight: 700, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
                  {confirmRemove === name ? (
                    <div style={{ display: "flex", gap: 6, flexShrink: 0, flexWrap: "wrap", justifyContent: "flex-end" }}>
                      <button
                        onClick={() => handleRemove(name)}
                        disabled={busy}
                        className="smooth-btn"
                        style={{
                          padding: "6px 10px",
                          borderRadius: 10,
                          border: "1px solid rgba(239,68,68,0.5)",
                          background: "rgba(239,68,68,0.25)",
                          color: "var(--danger-text)",
                          fontSize: 11,
                          fontWeight: 800,
                          cursor: busy ? "not-allowed" : "pointer",
                        }}
                      >
                        {busy ? "⏳" : "✓ تأكيد الحذف"}
                      </button>
                      <button
                        onClick={() => setConfirmRemove(null)}
                        className="smooth-btn"
                        style={{ ...S.clearBtn, fontSize: 11, padding: "6px 10px" }}
                      >
                        إلغاء
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => setConfirmRemove(name)}
                      className="smooth-btn"
                      style={{
                        padding: "6px 10px",
                        borderRadius: 10,
                        border: "1px solid rgb(var(--fg) / 0.12)",
                        background: "rgb(var(--fg) / 0.06)",
                        color: "rgb(var(--fg) / 0.5)",
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: "pointer",
                        flexShrink: 0,
                      }}
                    >
                      🗑️ حذف
                    </button>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

// ═══════════════════════════════════════════════════════════════════════
//  سجل التسجيلات: عرض/تعديل/حذف تسجيلات يوم محدد لحلقة محددة
// ═══════════════════════════════════════════════════════════════════════

interface HistoryEntry {
  studentName: string;
  hudur: string;
  hifzFrom: string;
  hifzTo: string;
  hifzScore: string;
  muraFrom: string;
  muraTo: string;
  muraScore: string;
  haqiba: string;
  istima: string;
  total: number;
  row: number;
}

// نموذج تسجيل واحد داخل شاشة التسجيلات (إضافة أو تعديل).
interface HistoryFormValues {
  hifz: RegRangeValue;
  mura: RegRangeValue;
  haqiba: boolean;
  istima: boolean;
}

const emptyHistoryForm = (): HistoryFormValues => ({
  hifz: emptyRegRangeValue(),
  mura: emptyRegRangeValue(),
  haqiba: false,
  istima: false,
});

// نُجهّز نموذج التعديل من صف الشيت: نحوّل «حفظ من/إلى/الدرجة» إلى اختيار
// سورة + آية مع الاحتفاظ بالنص الأصلي كما هو إن لم يعدّله المعلم.
function historyFormFromEntry(entry: HistoryEntry): HistoryFormValues {
  return {
    hifz: regRangeValueFromEntry(entry.hifzFrom, entry.hifzTo, entry.hifzScore),
    mura: regRangeValueFromEntry(entry.muraFrom, entry.muraTo, entry.muraScore),
    haqiba: String(entry.haqiba || "") === "نعم",
    istima: String(entry.istima || "") === "نعم",
  };
}

// الحد الأعلى لدرجة الحفظ/المراجعة في التسجيل العادي (30 = 30/25/20).
const HIFZ_MURA_MAX_POINTS = 30;

// أي طرف نختار له في نافذة السورة داخل شاشة التسجيلات.
type HistoryPickerTarget = {
  form: "add" | "edit";
  field: "hifz" | "mura";
  side: "from" | "to";
} | null;

// ── نجوم الأسبوع ──────────────────────────────────────────────────────
// أفضل طالبين في كل حلقة بمجموع نقاط الأسبوع الحالي (من الأحد)، ويُعرض كل من
// تعادل مع صاحب المركز الثاني. القائمة تبدأ من الصفر تلقائياً مع كل أسبوع جديد.
const WEEKLY_STARS_CACHE_KEY = "sailor-race:weekly-stars-v1";
const WEEKLY_STARS_TOP = 2;

interface WeeklyStar {
  name: string;
  total: number;
  rank: number;
}

// تواريخ الأسبوع الدراسي الحالي من الأحد حتى اليوم (بنفس منطق «اليوم يبدأ 6 صباحاً»).
function currentWeekDates(): string[] {
  const today = getRiyadhDateISO();
  const [y, m, d] = today.split("-").map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = base.getUTCDay(); // الأحد = 0
  return Array.from({ length: dayOfWeek + 1 }, (_, i) => {
    const day = new Date(base.getTime() - (dayOfWeek - i) * 86400000);
    return day.toISOString().slice(0, 10);
  });
}

function rankWeeklyStars(totals: Map<string, number>): WeeklyStar[] {
  const sorted = [...totals.entries()]
    .filter(([, total]) => total > 0)
    .sort((a, b) => b[1] - a[1]);
  if (sorted.length === 0) return [];
  const cutoff = sorted[Math.min(WEEKLY_STARS_TOP, sorted.length) - 1][1];
  let rank = 0;
  let prev = Number.NaN;
  return sorted
    .filter(([, total]) => total >= cutoff)
    .map(([name, total]) => {
      if (total !== prev) rank += 1;
      prev = total;
      return { name, total, rank };
    });
}

type WeeklyDayCache = Record<string, Record<string, Record<string, number>>>; // يوم ← حلقة ← طالب ← نقاط

function readWeeklyCache(weekStart: string): WeeklyDayCache {
  try {
    const raw = JSON.parse(localStorage.getItem(WEEKLY_STARS_CACHE_KEY) || "null");
    return raw && raw.weekStart === weekStart && raw.days ? raw.days : {};
  } catch {
    return {};
  }
}

function writeWeeklyCache(weekStart: string, days: WeeklyDayCache) {
  try {
    localStorage.setItem(WEEKLY_STARS_CACHE_KEY, JSON.stringify({ weekStart, days }));
  } catch {
    // التخزين المحلي اختياري
  }
}

function WeeklyStars({
  schoolClasses,
  refreshKey,
  fullRefreshKey,
  defaultExpanded = false,
}: {
  schoolClasses: SchoolClass[];
  defaultExpanded?: boolean;
  refreshKey: number; // تسجيل جديد: نحدّث اليوم الحالي فقط
  fullRefreshKey: number; // تعديل تسجيلات أيام سابقة: نعيد قراءة الأسبوع كله
}) {
  const weekDates = currentWeekDates();
  const weekStart = weekDates[0];
  const [days, setDays] = useState<WeeklyDayCache>(() => readWeeklyCache(weekStart));
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [forceAll, setForceAll] = useState(0);
  // مقفلة افتراضياً حتى لا تأخذ مساحة كبيرة من صفحة التسجيل.
  const [expanded, setExpanded] = useState(defaultExpanded);
  const lastFullRef = useRef(`${forceAll}|${fullRefreshKey}`);

  const classIds = schoolClasses.map((c) => c.classId).join(",");

  useEffect(() => {
    if (!classIds) return;
    let active = true;
    const today = weekDates[weekDates.length - 1];
    const cached = readWeeklyCache(weekStart);
    const fullKey = `${forceAll}|${fullRefreshKey}`;
    const full = fullKey !== lastFullRef.current;
    lastFullRef.current = fullKey;
    // الأيام السابقة تُقرأ مرة واحدة ثم تُحفظ، واليوم الحالي يُحدَّث مع كل تسجيل جديد.
    const jobs: Array<{ date: string; teamId: string }> = [];
    weekDates.forEach((date) => {
      schoolClasses.forEach(({ classId }) => {
        if (full || date === today || !cached[date]?.[classId]) jobs.push({ date, teamId: classId });
      });
    });
    setLoading(true);
    setFailed(false);
    const next: WeeklyDayCache = JSON.parse(JSON.stringify(cached));
    let anyFailed = false;
    const run = async () => {
      // أربعة طلبات في نفس الوقت كحد أقصى حتى لا نُثقل Apps Script.
      for (let i = 0; i < jobs.length; i += 4) {
        await Promise.all(
          jobs.slice(i, i + 4).map(async ({ date, teamId }) => {
            try {
              const result = await callAppsScriptJsonp(
                APPS_SCRIPT_URL,
                "getEntries",
                { teamId, date },
                SHEET_READ_TIMEOUT_MS,
              );
              if (result?.status === "error") throw new Error(result.message);
              const perStudent: Record<string, number> = {};
              (Array.isArray(result?.entries) ? result.entries : []).forEach((entry: HistoryEntry) => {
                const name = String(entry.studentName || "").trim().replace(/\s+/g, " ");
                if (name) perStudent[name] = (perStudent[name] || 0) + safeNumber(entry.total);
              });
              next[date] = { ...(next[date] || {}), [teamId]: perStudent };
            } catch {
              anyFailed = true;
            }
          }),
        );
      }
      if (!active) return;
      writeWeeklyCache(weekStart, next);
      setDays(next);
      setFailed(anyFailed);
      setLoading(false);
    };
    run();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classIds, weekStart, refreshKey, forceAll, fullRefreshKey]);

  const starsByClass = schoolClasses.map((schoolClass) => {
    const totals = new Map<string, number>();
    weekDates.forEach((date) => {
      const perStudent = days[date]?.[schoolClass.classId] || {};
      Object.entries(perStudent).forEach(([name, pts]) => totals.set(name, (totals.get(name) || 0) + pts));
    });
    return { schoolClass, stars: rankWeeklyStars(totals) };
  });
  const starCount = starsByClass.reduce((sum, { stars }) => sum + stars.length, 0);

  return (
    <div style={{ ...S.card, padding: "14px 16px", marginBottom: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <button
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            background: "none",
            border: "none",
            padding: 0,
            cursor: "pointer",
            fontFamily: "'Tajawal',sans-serif",
          }}
        >
          <span style={{ ...S.sectionTitle, marginBottom: 0 }}>
            ⭐ نجوم الأسبوع
            {starCount > 0 && <span style={{ color: "var(--gold)", marginInlineStart: 6 }}>({starCount})</span>}
          </span>
          <span
            style={{
              color: "var(--text)",
              fontSize: 12,
              fontWeight: 800,
              background: "rgba(253,224,71,0.14)",
              border: "1px solid rgba(253,224,71,0.35)",
              borderRadius: 999,
              padding: "3px 12px",
            }}
          >
            {expanded ? "إخفاء ▴" : "عرض ▾"}
          </span>
        </button>
        {expanded && (
        <button
          onClick={() => setForceAll((v) => v + 1)}
          disabled={loading}
          className="smooth-btn"
          style={{
            background: "rgb(var(--fg) / 0.06)",
            border: "1px solid rgb(var(--fg) / 0.12)",
            borderRadius: 10,
            color: "rgb(var(--fg) / 0.7)",
            fontSize: 11,
            fontWeight: 700,
            padding: "4px 10px",
            cursor: loading ? "default" : "pointer",
          }}
        >
          {loading ? "⏳ تحديث..." : "🔄 تحديث"}
        </button>
        )}
      </div>
      {expanded && (
      <>
      <div style={{ color: "rgb(var(--fg) / 0.4)", fontSize: 11, margin: "8px 0 10px" }}>
        مجموع نقاط الأسبوع من الأحد · تبدأ من جديد كل أسبوع
        {failed && <span style={{ color: "var(--gold)" }}> · تعذر تحميل بعض الأيام</span>}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {starsByClass.map(({ schoolClass, stars }) => {
          const color = classColorBySlot(schoolClass.slot, schoolClass.version);
          return (
            <div
              key={schoolClass.classId}
              style={{
                borderRadius: 12,
                border: `1px solid ${color}40`,
                background: `${color}12`,
                padding: "8px 12px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: stars.length ? 6 : 0 }}>
                <div style={{ width: 9, height: 9, borderRadius: "50%", background: color, boxShadow: `0 0 6px ${color}` }} />
                <span style={{ color: "var(--text)", fontWeight: 800, fontSize: 13 }}>{schoolClass.className}</span>
                {!stars.length && (
                  <span style={{ color: "rgb(var(--fg) / 0.35)", fontSize: 11, marginInlineStart: "auto" }}>
                    {loading ? "..." : "لا توجد تسجيلات بعد"}
                  </span>
                )}
              </div>
              {stars.map((star) => (
                <div
                  key={star.name}
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "3px 0" }}
                >
                  <span style={{ color: "var(--text)", fontSize: 13, fontWeight: 700 }}>
                    <span style={{ marginInlineEnd: 6 }}>{MEDALS[star.rank - 1] || "🏅"}</span>
                    {star.name}
                  </span>
                  <span style={{ color: "var(--gold)", fontWeight: 800, fontSize: 12, fontFamily: "monospace" }}>
                    {formatPoints(star.total)} نقطة
                  </span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      </>
      )}
    </div>
  );
}

const normalizeStudentName = (name: unknown) => String(name || "").trim().replace(/\s+/g, " ");

function RegistrationsManager({
  open,
  onClose,
  schoolClasses,
  showToast,
}: {
  open: boolean;
  onClose: () => void;
  schoolClasses: SchoolClass[];
  showToast: ShowToastFn;
}) {
  const [teamId, setTeamId] = useState("");
  const [dateStr, setDateStr] = useState(getRiyadhDateISO());
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<HistoryEntry | null>(null);
  const [editValues, setEditValues] = useState<HistoryFormValues>(emptyHistoryForm());
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // إضافة تسجيل ليوم محدد (حتى لو كان اليوم بعيداً بأسبوع أو أكثر).
  const [adding, setAdding] = useState(false);
  // فلتر القائمة: الكل (افتراضي)، تم التسجيل (بدون الغياب التلقائي)،
  // لم يتم التسجيل (طلاب الحلقة الذين ليس لهم تسجيل من المعلم في اليوم المختار).
  const [listFilter, setListFilter] = useState<"all" | "done" | "missing">("all");
  const showMissing = listFilter === "missing";
  const [pickStudent, setPickStudent] = useState("");
  const [manualName, setManualName] = useState("");
  const [addValues, setAddValues] = useState<HistoryFormValues>(emptyHistoryForm());

  // ── نافذة اختيار السورة/الآية (نفس التسجيل العادي) ──
  const [pickTarget, setPickTarget] = useState<HistoryPickerTarget>(null);

  useEffect(() => {
    if (!open) return;
    setConfirmDelete(null);
    setEditing(null);
    setAdding(false);
    setPickTarget(null);
    if (!teamId && schoolClasses.length > 0) setTeamId(schoolClasses[0].classId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || !teamId || !dateStr) return;
    let active = true;
    setLoading(true);
    setAdding(false);
    setPickTarget(null);
    callAppsScriptJsonp(APPS_SCRIPT_URL, "getEntries", { teamId, date: dateStr }, SHEET_READ_TIMEOUT_MS)
      .then((result: any) => {
        if (!active) return;
        if (result?.status === "error") throw new Error(result.message || "تعذر جلب التسجيلات");
        setEntries(Array.isArray(result?.entries) ? result.entries : []);
      })
      .catch((err: any) => {
        if (active) {
          setEntries([]);
          showToast("❌ " + (err?.message ?? "تعذر جلب التسجيلات"), false);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, teamId, dateStr]);

  if (!open) return null;

  const currentClass = schoolClasses.find((c) => c.classId === teamId) || null;

  const accentColor = currentClass ? classColorBySlot(currentClass.slot) : "#6366f1";

  // صف «غائب» في الشيت يكتبه الغياب التلقائي فقط (الموقع يسجل الطالب حاضراً دائماً)،
  // فنعدّ صاحبه «لم يتم تسجيله» حتى يسجّله المعلم إن حضر.
  const autoAbsentNames = new Set(
    entries.filter((e) => String(e.hudur || "").trim() === "غائب").map((e) => normalizeStudentName(e.studentName)),
  );
  const registeredEntries = entries.filter((e) => String(e.hudur || "").trim() !== "غائب");
  const registeredNames = new Set(registeredEntries.map((e) => normalizeStudentName(e.studentName)));
  const missingStudents = (currentClass?.students || []).filter(
    (name) => !registeredNames.has(normalizeStudentName(name)),
  );

  // نقرأ التسجيلات الحقيقية من الشيت — نستعملها أيضاً للتحقق بعد أي مهلة/خطأ
  // في عملية كتابة قد تكون نجحت فعلاً، حتى لا نُظهر فشلاً كاذباً للمعلم.
  const readEntries = async (): Promise<HistoryEntry[] | null> => {
    try {
      const result = await callAppsScriptJsonp(
        APPS_SCRIPT_URL,
        "getEntries",
        { teamId, date: dateStr },
        SHEET_READ_TIMEOUT_MS,
      );
      if (result?.status !== "ok") return null;
      return Array.isArray(result?.entries) ? result.entries : [];
    } catch {
      return null;
    }
  };

  const refreshEntries = async () => {
    const fresh = await readEntries();
    if (fresh) setEntries(fresh);
    return fresh;
  };

  const startEdit = (entry: HistoryEntry) => {
    setEditing(entry);
    setEditValues(historyFormFromEntry(entry));
    setPickTarget(null);
  };

  // نُحدّث بند «حفظ» أو «مراجعة» في نموذج الإضافة أو التعديل.
  const patchRange = (
    form: "add" | "edit",
    field: "hifz" | "mura",
    updater: (prev: RegRangeValue) => RegRangeValue,
  ) => {
    if (form === "add") {
      setAddValues((prev) =>
        field === "hifz" ? { ...prev, hifz: updater(prev.hifz) } : { ...prev, mura: updater(prev.mura) },
      );
      return;
    }
    setEditValues((prev) =>
      field === "hifz" ? { ...prev, hifz: updater(prev.hifz) } : { ...prev, mura: updater(prev.mura) },
    );
  };

  // نفس أعمدة التسجيل العادي: الحفظ/المراجعة تُكتب «اسم السورة آية رقم» مع الدرجة.
  const buildEntryPayload = (values: HistoryFormValues, targetName: string) => {
    const hifz = serializeRegRange(values.hifz, HIFZ_MURA_MAX_POINTS);
    const mura = serializeRegRange(values.mura, HIFZ_MURA_MAX_POINTS);
    return {
      studentName: targetName,
      teamId,
      teamName: currentClass?.name || "",
      date: dateStr,
      hudur: true,
      hifzFrom: hifz.from,
      hifzTo: hifz.to,
      hifzScore: hifz.score,
      muraFrom: mura.from,
      muraTo: mura.to,
      muraScore: mura.score,
      haqiba: values.haqiba ? "نعم" : "لا",
      istima: values.istima ? "نعم" : "لا",
      totalPoints: null,
    };
  };

  // هل الطالب موجود فعلاً في تسجيلات هذا اليوم؟ (للتحقق بعد فشل الحذف)
  const entryExists = async (name: string): Promise<boolean | null> => {
    const fresh = await readEntries();
    if (!fresh) return null;
    setEntries(fresh);
    return fresh.some((entry) => entry.studentName === name);
  };

  // هل وصلت القيم التي أرسلناها فعلاً إلى الشيت؟ نتحقق منها قبل إظهار أي فشل،
  // لأن عملية الكتابة قد تنجح في الشيت ثم يتأخر الرد (أو ينتهي الوقت) فيظهر خطأ كاذب.
  const entrySaved = async (
    name: string,
    payload: ReturnType<typeof buildEntryPayload>,
  ): Promise<boolean | null> => {
    const fresh = await readEntries();
    if (!fresh) return null;
    setEntries(fresh);
    const found = fresh.find((entry) => entry.studentName === name);
    if (!found) return false;
    const same = (stored: unknown, sent: unknown) =>
      String(stored ?? "").trim() === String(sent ?? "").trim();
    return (
      same(found.hifzFrom, payload.hifzFrom) &&
      same(found.hifzTo, payload.hifzTo) &&
      same(found.hifzScore, payload.hifzScore) &&
      same(found.muraFrom, payload.muraFrom) &&
      same(found.muraTo, payload.muraTo) &&
      same(found.muraScore, payload.muraScore)
    );
  };

  const saveEdit = async () => {
    if (!editing) return;
    setSaving(true);
    const name = editing.studentName;
    const payload = buildEntryPayload(editValues, name);
    try {
      const result = await callAppsScriptJsonp(
        APPS_SCRIPT_URL,
        "saveEntry",
        { mode: "replace", payload: JSON.stringify(payload) },
        SHEET_WRITE_TIMEOUT_MS,
      );
      if (result?.status === "error") throw new Error(result.message || "تعذر حفظ التعديل");
      showToast("✅ تم حفظ التعديل وتحديث تقرير الحلقة بنفس التاريخ");
      setEditing(null);
      await refreshEntries();
    } catch (e: any) {
      if (await entrySaved(name, payload)) {
        showToast("✅ تم حفظ التعديل (تأخر رد Google Sheets فقط)");
        setEditing(null);
      } else if (isTimeoutError(e)) {
        showToast("⚠️ تعذر تأكيد حفظ التعديل؛ أعد المحاولة بعد لحظات", false);
      } else {
        showToast("❌ " + (e?.message ?? "خطأ"), false);
      }
    }
    setSaving(false);
  };  // إضافة تسجيل ليوم مختار: يُكتب بنفس التاريخ المختار (حتى لو كان قبل أسبوع)،
  // ويُحدّث تقرير الحلقة لصف الطالب في ذلك اليوم مباشرة.
  const saveNewEntry = async () => {
    if (!teamId) {
      showToast("❌ اختر الحلقة أولاً", false);
      return;
    }
    const name = (manualName.trim() || pickStudent).trim().replace(/\s+/g, " ");
    if (!name) {
      showToast("❌ اختر الطالب أو اكتب اسمه", false);
      return;
    }
    setSaving(true);
    const payload = buildEntryPayload(addValues, name);
    try {
      const result = await callAppsScriptJsonp(
        APPS_SCRIPT_URL,
        "saveEntry",
        { mode: "replace", payload: JSON.stringify(payload) },
        SHEET_WRITE_TIMEOUT_MS,
      );
      if (result?.status === "error") throw new Error(result.message || "تعذر إضافة التسجيل");
      showToast(`✅ تم إضافة تسجيل ${name} ليوم ${dateStr} وتحديث التقرير`);
      setAdding(false);
      setPickStudent("");
      setManualName("");
      setAddValues(emptyHistoryForm());
      await refreshEntries();
    } catch (e: any) {
      if (await entrySaved(name, payload)) {
        showToast(`✅ تم إضافة تسجيل ${name} ليوم ${dateStr} (تأخر رد Google Sheets فقط)`);
        setAdding(false);
        setPickStudent("");
        setManualName("");
        setAddValues(emptyHistoryForm());
      } else if (isTimeoutError(e)) {
        showToast("⚠️ تعذر تأكيد حفظ التسجيل؛ أعد المحاولة بعد لحظات", false);
      } else {
        showToast("❌ " + (e?.message ?? "خطأ"), false);
      }
    }
    setSaving(false);
  };

  const handleDelete = async (name: string) => {
    setSaving(true);
    try {
      const result = await callAppsScriptJsonp(
        APPS_SCRIPT_URL,
        "deleteEntry",
        { teamId, date: dateStr, studentName: name },
        SHEET_WRITE_TIMEOUT_MS,
      );
      if (result?.status === "error") throw new Error(result.message || "تعذر حذف التسجيل");
      showToast("🗑️ " + (result.message || "تم حذف التسجيل وتحديث تقرير الحلقة"));
      setConfirmDelete(null);
      setEntries((prev) => prev.filter((e) => e.studentName !== name));
    } catch (e: any) {
      // الحذف أيضاً يعيد بناء التقرير، فقد ينجح ثم يتأخر الرد.
      const exists = await entryExists(name);
      if (exists === false) {
        showToast("🗑️ تم حذف التسجيل وتحديث تقرير الحلقة (تأخر رد Google Sheets فقط)");
        setConfirmDelete(null);
        setEntries((prev) => prev.filter((entry) => entry.studentName !== name));
      } else if (isTimeoutError(e)) {
        showToast("⚠️ تعذر تأكيد حذف التسجيل؛ أعد المحاولة بعد لحظات", false);
      } else {
        showToast("❌ " + (e?.message ?? "خطأ"), false);
      }
    }
    setSaving(false);
  };

  const quickDate = (daysBack: number) => {
    const d = new Date();
    d.setDate(d.getDate() - daysBack);
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Riyadh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(d);
    const y = parts.find((p) => p.type === "year")?.value || "";
    const m = parts.find((p) => p.type === "month")?.value || "";
    const day = parts.find((p) => p.type === "day")?.value || "";
    setDateStr(`${y}-${m}-${day}`);
  };

  const chipStyle = (selected: boolean, c: SchoolClass): React.CSSProperties => ({
    padding: "9px 13px",
    borderRadius: 12,
    border: `1.5px solid ${selected ? classColorBySlot(c.slot) : "rgb(var(--fg) / 0.12)"}`,
    background: selected ? `${classColorBySlot(c.slot)}33` : "rgb(var(--fg) / 0.05)",
    color: selected ? "var(--text)" : "rgb(var(--fg) / 0.55)",
    fontSize: 12,
    fontWeight: 800,
    cursor: "pointer",
  });

  return createPortal(
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1200,
        background: "rgba(0,0,0,0.78)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          background: "var(--sheet)",
          border: "1.5px solid rgba(56,189,248,0.4)",
          borderRadius: "22px 22px 0 0",
          width: "100%",
          maxWidth: 430,
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          // النافذة نفسها هي منطقة التمرير: بدون ذلك يدفع النموذج الطويل القائمة خارج الشاشة
          overflowY: "auto",
          overflowX: "hidden",
          overscrollBehavior: "contain",
          // الحشوة العلوية على الرأس نفسه حتى يلتصق بأعلى النافذة عند التمرير دون فراغ
          padding: "0 16px calc(30px + env(safe-area-inset-bottom, 0px))",
          fontFamily: "'Tajawal',sans-serif",
          boxSizing: "border-box" as const,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            // رأس ثابت: يبقى زر الإغلاق ظاهراً أثناء التمرير، والخلفية تغطي ما يمر تحته
            position: "sticky",
            top: 0,
            zIndex: 2,
            background: "var(--sheet)",
            margin: "0 -16px 12px",
            padding: "18px 16px 12px",
          }}
        >
          <div style={{ color: "var(--text)", fontWeight: 900, fontSize: 16 }}>🗂️ التسجيلات</div>
          <button onClick={onClose} className="smooth-btn" style={{ ...S.clearBtn, fontSize: 12 }}>
            ✕ إغلاق
          </button>
        </div>

        <label style={S.label}>الحلقة</label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
          {schoolClasses.map((c) => (
            <button
              key={c.classId}
              onClick={() => setTeamId(c.classId)}
              className="smooth-btn"
              style={chipStyle(teamId === c.classId, c)}
            >
              {c.name}
            </button>
          ))}
        </div>

        <label style={S.label}>اليوم</label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12, alignItems: "center" }}>
          {[
            { label: "اليوم", days: 0 },
            { label: "أمس", days: 1 },
            { label: "قبل أمس", days: 2 },
          ].map((opt) => (
            <button
              key={opt.label}
              onClick={() => quickDate(opt.days)}
              className="smooth-btn"
              style={{
                padding: "8px 13px",
                borderRadius: 12,
                border: "1.5px solid rgb(var(--fg) / 0.12)",
                background: "rgb(var(--fg) / 0.05)",
                color: "rgb(var(--fg) / 0.55)",
                fontSize: 12,
                fontWeight: 800,
                cursor: "pointer",
              }}
            >
              {opt.label}
            </button>
          ))}
          <input
            type="date"
            value={dateStr}
            onChange={(e) => setDateStr(e.target.value)}
            style={{
              ...S.input,
              marginBottom: 0,
              padding: "8px 10px",
              fontSize: 13,
              width: "auto",
              flex: 1,
              minWidth: 130,
              colorScheme: "dark",
            }}
          />
        </div>

        <label style={S.label}>
          التسجيلات {currentClass ? `— ${currentClass.name}` : ""} {dateStr ? `(${dateStr})` : ""}
        </label>
        {currentClass && !loading && !adding && (
          <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
            {([
              { key: "all", label: `📋 الكل (${entries.length})` },
              { key: "done", label: `✅ تم التسجيل (${registeredEntries.length})` },
              { key: "missing", label: `⏳ لم يتم التسجيل (${missingStudents.length})` },
            ] as const).map((opt) => (
              <button
                key={opt.key}
                onClick={() => setListFilter(opt.key)}
                className="smooth-btn"
                style={{
                  flex: 1,
                  padding: "9px 6px",
                  borderRadius: 12,
                  border: `1.5px solid ${listFilter === opt.key ? accentColor : "rgb(var(--fg) / 0.12)"}`,
                  background: listFilter === opt.key ? `${accentColor}30` : "rgb(var(--fg) / 0.05)",
                  color: listFilter === opt.key ? "var(--text)" : "rgb(var(--fg) / 0.55)",
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: "pointer",
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
        <div>
          {loading && (
            <div style={{ color: "rgb(var(--fg) / 0.5)", fontSize: 12, textAlign: "center", padding: 18 }}>
              ⏳ جارٍ التحميل...
            </div>
          )}
          {!loading && showMissing && !adding && currentClass && (
            <div>
              {missingStudents.length === 0 && (
                <div style={{ color: "var(--ok)", fontSize: 13, fontWeight: 800, textAlign: "center", padding: 16 }}>
                  ✅ كل طلاب الحلقة مسجّلون في هذا اليوم
                </div>
              )}
              {missingStudents.map((name) => (
                <div
                  key={name}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "9px 12px",
                    borderRadius: 12,
                    border: "1px solid rgb(var(--fg) / 0.08)",
                    background: "rgb(var(--fg) / 0.04)",
                    marginBottom: 6,
                  }}
                >
                  <span style={{ color: "var(--text)", fontWeight: 800, fontSize: 13 }}>
                    {name}
                    {autoAbsentNames.has(normalizeStudentName(name)) && (
                      <span style={{ ...S.badge, marginInlineStart: 6 }}>غياب تلقائي</span>
                    )}
                  </span>
                  <button
                    onClick={() => {
                      setListFilter("all");
                      setAdding(true);
                      setPickStudent(name);
                      setManualName("");
                      setAddValues(emptyHistoryForm());
                    }}
                    className="smooth-btn"
                    style={{
                      padding: "6px 12px",
                      borderRadius: 10,
                      border: "none",
                      background: "linear-gradient(180deg,#22c55e,#15803d)",
                      color: "#fff",
                      fontSize: 12,
                      fontWeight: 900,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    ➕ سجّل
                  </button>
                </div>
              ))}
            </div>
          )}

          {!loading && !showMissing && entries.length === 0 && !adding && (
            <div style={{ textAlign: "center", padding: "16px 12px" }}>
              <div style={{ color: "rgb(var(--fg) / 0.35)", fontSize: 12, marginBottom: 12 }}>
                لا توجد تسجيلات بهذا اليوم لهذه الحلقة
              </div>
              {currentClass && (
                <button
                  onClick={() => {
                    setAdding(true);
                    setPickStudent(currentClass.students[0] || "");
                    setManualName("");
                    setAddValues(emptyHistoryForm());
                  }}
                  className="smooth-btn"
                  style={{
                    padding: "12px 20px",
                    borderRadius: 14,
                    border: "none",
                    background: "linear-gradient(180deg,#22c55e,#15803d)",
                    color: "#fff",
                    fontSize: 13,
                    fontWeight: 900,
                    cursor: "pointer",
                  }}
                >
                  ➕ أضف التسجيل
                </button>
              )}
            </div>
          )}

          {!loading && !showMissing && entries.length > 0 && !adding && currentClass && (
            <button
              onClick={() => {
                setAdding(true);
                setPickStudent(currentClass.students[0] || "");
                setManualName("");
                setAddValues(emptyHistoryForm());
              }}
              className="smooth-btn"
              style={{
                width: "100%",
                padding: "11px",
                borderRadius: 12,
                border: "1px dashed rgba(34,197,94,0.5)",
                background: "rgba(34,197,94,0.1)",
                color: "var(--ok)",
                fontSize: 12,
                fontWeight: 800,
                cursor: "pointer",
                marginBottom: 10,
              }}
            >
              ➕ أضف تسجيلاً آخر لهذا اليوم
            </button>
          )}

          {adding && currentClass && (
            <div
              style={{
                padding: "12px",
                borderRadius: 12,
                border: "1.5px solid rgba(34,197,94,0.35)",
                background: "rgba(34,197,94,0.07)",
                marginBottom: 10,
              }}
            >
              <div style={{ color: "var(--text)", fontWeight: 900, fontSize: 13, marginBottom: 8 }}>
                ➕ إضافة تسجيل ليوم {dateStr}
              </div>

              <div style={{ color: "rgb(var(--fg) / 0.5)", fontSize: 11, fontWeight: 700, marginBottom: 6 }}>
                اختر الطالب
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                {currentClass.students.map((name) => (
                  <button
                    key={name}
                    onClick={() => {
                      setPickStudent(name);
                      setManualName("");
                    }}
                    className="smooth-btn"
                    style={{
                      padding: "7px 11px",
                      borderRadius: 10,
                      border: `1.5px solid ${pickStudent === name && !manualName.trim() ? "#22c55e" : "rgb(var(--fg) / 0.12)"}`,
                      background: pickStudent === name && !manualName.trim() ? "rgba(34,197,94,0.25)" : "rgb(var(--fg) / 0.05)",
                      color: pickStudent === name && !manualName.trim() ? "var(--text)" : "rgb(var(--fg) / 0.55)",
                      fontSize: 12,
                      fontWeight: 800,
                      cursor: "pointer",
                    }}
                  >
                    {name}
                  </button>
                ))}
                {currentClass.students.length === 0 && (
                  <div style={{ color: "rgb(var(--fg) / 0.35)", fontSize: 11 }}>لا يوجد طلاب في هذه الحلقة</div>
                )}
              </div>

              <input
                value={manualName}
                onChange={(e) => setManualName(e.target.value)}
                placeholder="أو اكتب اسم طالب جديد (يُضاف للحلقة)"
                style={{ ...S.input, marginBottom: 10, padding: "9px 10px", fontSize: 12 }}
              />

              <SurahRangeField
                label="الحفظ"
                value={addValues.hifz}
                accentColor={accentColor}
                points={HIFZ_MURA_MAX_POINTS}
                onChange={(updater) => patchRange("add", "hifz", updater)}
                onOpenPicker={(side) => setPickTarget({ form: "add", field: "hifz", side })}
              />
              <SurahRangeField
                label="المراجعة"
                value={addValues.mura}
                accentColor={accentColor}
                points={HIFZ_MURA_MAX_POINTS}
                onChange={(updater) => patchRange("add", "mura", updater)}
                onOpenPicker={(side) => setPickTarget({ form: "add", field: "mura", side })}
              />

              <div style={{ display: "flex", gap: 14, margin: "10px 0" }}>
                <label
                  style={{ display: "flex", alignItems: "center", gap: 6, color: "rgb(var(--fg) / 0.7)", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
                >
                  <input
                    type="checkbox"
                    checked={addValues.haqiba}
                    onChange={(e) => setAddValues((v) => ({ ...v, haqiba: e.target.checked }))}
                    style={{ width: 16, height: 16, accentColor: "#38bdf8" }}
                  />
                  حقيبة: {addValues.haqiba ? "نعم" : "لا"}
                </label>
                <label
                  style={{ display: "flex", alignItems: "center", gap: 6, color: "rgb(var(--fg) / 0.7)", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
                >
                  <input
                    type="checkbox"
                    checked={addValues.istima}
                    onChange={(e) => setAddValues((v) => ({ ...v, istima: e.target.checked }))}
                    style={{ width: 16, height: 16, accentColor: "#38bdf8" }}
                  />
                  الاستماع: {addValues.istima ? "نعم" : "لا"}
                </label>
              </div>

              <div style={{ color: "rgb(var(--fg) / 0.4)", fontSize: 10.5, marginBottom: 8 }}>
                يُحسب الحضور تلقائياً (+10) — ويُحدّث صف هذا اليوم بنفس التاريخ في تقرير الحلقة.
              </div>

              <div style={{ display: "flex", gap: 8 }}>
                <button
                  onClick={saveNewEntry}
                  disabled={saving}
                  className="smooth-btn"
                  style={{
                    flex: 1,
                    padding: "11px",
                    borderRadius: 12,
                    border: "none",
                    background: saving ? "rgb(var(--fg) / 0.08)" : "linear-gradient(180deg,#22c55e,#15803d)",
                    color: saving ? "rgb(var(--fg) / 0.35)" : "#fff",
                    fontSize: 13,
                    fontWeight: 900,
                    cursor: saving ? "not-allowed" : "pointer",
                  }}
                >
                  {saving ? "⏳ جارٍ الحفظ..." : "💾 إضافة التسجيل"}
                </button>
                <button
                  onClick={() => {
                    setAdding(false);
                    setManualName("");
                    setAddValues(emptyHistoryForm());
                    setPickTarget(null);
                  }}
                  className="smooth-btn"
                  style={{ ...S.clearBtn, fontSize: 12 }}
                >
                  إلغاء
                </button>
              </div>
            </div>
          )}

          {!loading &&
            !showMissing &&
            (listFilter === "done" ? registeredEntries : entries).map((entry) => (
              <div
                key={entry.studentName}
                style={{
                  padding: "10px 12px",
                  borderRadius: 12,
                  border: "1px solid rgb(var(--fg) / 0.08)",
                  background: "rgb(var(--fg) / 0.04)",
                  marginBottom: 8,
                }}
              >
                {editing?.studentName === entry.studentName ? (
                  <>
                    <div style={{ color: "var(--text)", fontWeight: 800, fontSize: 13, marginBottom: 8 }}>
                      ✏️ تعديل: {entry.studentName}
                    </div>
                    <SurahRangeField
                      label="الحفظ"
                      value={editValues.hifz}
                      accentColor={accentColor}
                      points={HIFZ_MURA_MAX_POINTS}
                      onChange={(updater) => patchRange("edit", "hifz", updater)}
                      onOpenPicker={(side) => setPickTarget({ form: "edit", field: "hifz", side })}
                    />
                    <SurahRangeField
                      label="المراجعة"
                      value={editValues.mura}
                      accentColor={accentColor}
                      points={HIFZ_MURA_MAX_POINTS}
                      onChange={(updater) => patchRange("edit", "mura", updater)}
                      onOpenPicker={(side) => setPickTarget({ form: "edit", field: "mura", side })}
                    />
                    <div style={{ display: "flex", gap: 14, margin: "10px 0" }}>
                      <label
                        style={{ display: "flex", alignItems: "center", gap: 6, color: "rgb(var(--fg) / 0.7)", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
                      >
                        <input
                          type="checkbox"
                          checked={editValues.haqiba}
                          onChange={(e) => setEditValues((v) => ({ ...v, haqiba: e.target.checked }))}
                          style={{ width: 16, height: 16, accentColor: "#38bdf8" }}
                        />
                        حقيبة: {editValues.haqiba ? "نعم" : "لا"}
                      </label>
                      <label
                        style={{ display: "flex", alignItems: "center", gap: 6, color: "rgb(var(--fg) / 0.7)", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
                      >
                        <input
                          type="checkbox"
                          checked={editValues.istima}
                          onChange={(e) => setEditValues((v) => ({ ...v, istima: e.target.checked }))}
                          style={{ width: 16, height: 16, accentColor: "#38bdf8" }}
                        />
                        الاستماع: {editValues.istima ? "نعم" : "لا"}
                      </label>
                    </div>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        onClick={saveEdit}
                        disabled={saving}
                        className="smooth-btn"
                        style={{
                          flex: 1,
                          padding: "11px",
                          borderRadius: 12,
                          border: "none",
                          background: saving ? "rgb(var(--fg) / 0.08)" : "linear-gradient(180deg,#22c55e,#15803d)",
                          color: saving ? "rgb(var(--fg) / 0.35)" : "#fff",
                          fontSize: 13,
                          fontWeight: 900,
                          cursor: saving ? "not-allowed" : "pointer",
                        }}
                      >
                        {saving ? "⏳ جارٍ الحفظ..." : "💾 حفظ التعديل"}
                      </button>
                      <button
                        onClick={() => {
                          setEditing(null);
                          setPickTarget(null);
                        }}
                        className="smooth-btn"
                        style={{ ...S.clearBtn, fontSize: 12 }}
                      >
                        إلغاء
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                      <span style={{ color: "var(--text)", fontWeight: 800, fontSize: 13 }}>{entry.studentName}</span>
                      <span style={{ color: "var(--gold)", fontWeight: 900, fontSize: 13 }}>{entry.total} نقطة</span>
                    </div>
                    <div style={{ color: "rgb(var(--fg) / 0.45)", fontSize: 11, lineHeight: 1.7, marginBottom: 8 }}>
                      حفظ: {entry.hifzFrom || "—"} → {entry.hifzTo || "—"} ({entry.hifzScore || "—"}) | مراجعة: {entry.muraFrom || "—"} → {entry.muraTo || "—"} ({entry.muraScore || "—"}) | حقيبة: {entry.haqiba || "—"} | استماع: {entry.istima || "—"}
                    </div>
                    {confirmDelete === entry.studentName ? (
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          onClick={() => handleDelete(entry.studentName)}
                          disabled={saving}
                          className="smooth-btn"
                          style={{
                            flex: 1,
                            padding: "9px",
                            borderRadius: 10,
                            border: "1px solid rgba(239,68,68,0.5)",
                            background: "rgba(239,68,68,0.25)",
                            color: "var(--danger-text)",
                            fontSize: 12,
                            fontWeight: 800,
                            cursor: saving ? "not-allowed" : "pointer",
                          }}
                        >
                          {saving ? "⏳" : "✓ تأكيد الحذف"}
                        </button>
                        <button onClick={() => setConfirmDelete(null)} className="smooth-btn" style={{ ...S.clearBtn, fontSize: 12 }}>
                          إلغاء
                        </button>
                      </div>
                    ) : (
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          onClick={() => startEdit(entry)}
                          className="smooth-btn"
                          style={{
                            flex: 1,
                            padding: "9px",
                            borderRadius: 10,
                            border: "1px solid rgba(56,189,248,0.35)",
                            background: "rgba(56,189,248,0.12)",
                            color: "var(--info-text)",
                            fontSize: 12,
                            fontWeight: 800,
                            cursor: "pointer",
                          }}
                        >
                          ✏️ تعديل
                        </button>
                        <button
                          onClick={() => setConfirmDelete(entry.studentName)}
                          className="smooth-btn"
                          style={{
                            flex: 1,
                            padding: "9px",
                            borderRadius: 10,
                            border: "1px solid rgb(var(--fg) / 0.12)",
                            background: "rgb(var(--fg) / 0.06)",
                            color: "rgb(var(--fg) / 0.5)",
                            fontSize: 12,
                            fontWeight: 700,
                            cursor: "pointer",
                          }}
                        >
                          🗑️ حذف
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            ))}
        </div>
      </div>

      {/* ── نافذة اختيار السورة والآية (نفس التسجيل العادي) ── */}
      {pickTarget &&
        (() => {
          const isAdd = pickTarget.form === "add";
          const fieldValue = (isAdd ? addValues : editValues)[pickTarget.field];
          const isFrom = pickTarget.side === "from";
          const label = pickTarget.field === "hifz" ? "الحفظ" : "المراجعة";

          return (
            <SurahPickerModal
              key={`${pickTarget.form}-${pickTarget.field}-${pickTarget.side}`}
              open
              title={`${label} — ${isFrom ? "من" : "إلى"}`}
              point={isFrom ? fieldValue.range.from : fieldValue.range.to}
              accentColor={accentColor}
              onSelectSurah={(surahIndex) =>
                patchRange(pickTarget.form, pickTarget.field, (prev) =>
                  isFrom
                    ? {
                        ...prev,
                        touched: true,
                        range: { from: { surahIndex, ayah: null }, to: { surahIndex, ayah: null } },
                      }
                    : { ...prev, touched: true, range: { ...prev.range, to: { surahIndex, ayah: null } } },
                )
              }
              onAyahChange={(ayah) =>
                patchRange(pickTarget.form, pickTarget.field, (prev) =>
                  isFrom
                    ? { ...prev, touched: true, range: { ...prev.range, from: { ...prev.range.from, ayah } } }
                    : { ...prev, touched: true, range: { ...prev.range, to: { ...prev.range.to, ayah } } },
                )
              }
              onClearPoint={() =>
                patchRange(pickTarget.form, pickTarget.field, (prev) =>
                  isFrom
                    ? { ...prev, touched: true, range: { from: emptySurahPoint(), to: emptySurahPoint() } }
                    : { ...prev, touched: true, range: { ...prev.range, to: emptySurahPoint() } },
                )
              }
              onClose={() => setPickTarget(null)}
              onConfirm={() => {
                // بعد تأكيد «من» ننتقل تلقائياً إلى «إلى»، وبعده نغلق النافذة.
                if (isFrom) {
                  setPickTarget({ ...pickTarget, side: "to" });
                  return;
                }
                setPickTarget(null);
              }}
              confirmLabel={isFrom ? "التالي: اختر «إلى»" : "✔ تأكيد"}
            />
          );
        })()}
    </div>,
    document.body,
  );
}
