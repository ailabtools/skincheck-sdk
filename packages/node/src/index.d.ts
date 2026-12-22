export interface SkinCheckConfig {
  apiKey: string;
  /** Trusted HTTPS origin. Defaults to https://www.skincheck.pro. */
  baseUrl?: string;
  /** Per request. Defaults to 90,000 ms. */
  timeoutMs?: number;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface PollOptions extends RequestOptions {
  /** Includes the final result request. Defaults to 360,000 ms. */
  timeoutMs?: number;
  /** From 2,000 to 5,000 ms. Defaults to 2,500 ms. */
  intervalMs?: number;
}

export interface AdvancedOptions extends RequestOptions {
  faceQualityControl?: 0 | 1;
  returnRectConfidence?: 0 | 1;
  returnMaps?: 'red_area';
}

export type ProMap =
  | 'red_area' | 'brown_area' | 'texture_enhanced_pores' | 'texture_enhanced_blackheads'
  | 'texture_enhanced_oily_area' | 'texture_enhanced_lines' | 'water_area' | 'rough_area'
  | 'roi_outline_map' | 'texture_enhanced_bw' | 'right_roi_outline_map' | 'left_roi_outline_map';

export type ProMark =
  | 'wrinkle_mark' | 'right_nasolabial_list' | 'right_mouth_list' | 'right_eye_wrinkle_list'
  | 'right_crowsfeet_list' | 'right_cheek_list' | 'left_nasolabial_list' | 'left_mouth_list'
  | 'left_eye_wrinkle_list' | 'left_crowsfeet_list' | 'left_cheek_list' | 'glabella_wrinkle_list'
  | 'forehead_wrinkle_list' | 'dark_circle_outline' | 'sensitivity_mark' | 'melanin_mark' | 'cheekbone_mark';

/** Supply six hexadecimal digits per color, without a leading #. */
export interface RoiOutlineColor {
  pores_color?: string;
  blackhead_color?: string;
  wrinkle_color?: string;
  fine_line_color?: string;
  closed_comedones_color?: string;
  acne_pustule_color?: string;
  acne_nodule_color?: string;
  acne_color?: string;
  brown_spot_color?: string;
}

export interface ProOptions extends RequestOptions {
  leftSideImage?: Uint8Array;
  rightSideImage?: Uint8Array;
  /** Requires one or both side images. */
  returnSideResults?: 'jawline_info';
  returnMaps?: readonly ProMap[];
  returnMarks?: readonly ProMark[];
  roiOutlineColor?: RoiOutlineColor;
}

export type AdviceLanguage =
  | 'en' | 'zh-CN' | 'zh-TW' | 'zh-HK' | 'ja' | 'ko' | 'fr' | 'de' | 'es' | 'it' | 'pt' | 'vi' | 'id';

export type OutputLanguage =
  | 'de-DE' | 'en-US' | 'es-ES' | 'fr-FR' | 'ja-JP' | 'ko-KR' | 'ru-RU' | 'zh-CN' | 'zh-TW';

export interface SkincareAdviceOptions extends RequestOptions {
  language?: AdviceLanguage;
}

export interface FaceRatingOptions extends RequestOptions {
  outputLanguage?: OutputLanguage;
}

export interface AttractivenessTestOptions extends RequestOptions {
  prompt?: string;
  aspectRatio?: string;
}

export type Product =
  | 'skin_analysis_basic' | 'skin_analysis_advanced' | 'skin_analysis_pro'
  | 'skincare_recommendations' | 'face_rating' | 'attractiveness_test';

export interface Task<P extends Product = Product> {
  task_id: string;
  product: P;
  status: 'queued' | 'processing' | 'succeeded';
  created_at?: number;
  completed_at?: number | null;
  expires_at?: number | null;
  [field: string]: unknown;
}

export interface QueuedTask<P extends Product = Product> extends Task<P> {
  status: 'queued';
}

export interface CompletedTask<P extends Product = Product> extends Task<P> {
  status: 'succeeded';
  result: Record<string, unknown>;
}

export type ProTask = CompletedTask<'skin_analysis_pro'>;

export interface Envelope<T extends Task = Task> {
  error_code: 'OK';
  code: 0;
  msg: string;
  hasnext?: number;
  lastid?: string | number;
  data: T;
  [field: string]: unknown;
}

export class SkinCheckApiError extends Error {
  constructor(code: string, message: string, details?: { httpStatus?: number; businessCode?: number });
  readonly code: string;
  readonly httpStatus?: number;
  readonly businessCode?: number;
}

export class SkinCheckClient {
  constructor(config: SkinCheckConfig);
  analyzeSkinBasic(image: Uint8Array, options?: RequestOptions): Promise<Envelope<CompletedTask<'skin_analysis_basic'>>>;
  analyzeSkinAdvanced(image: Uint8Array, options?: AdvancedOptions): Promise<Envelope<CompletedTask<'skin_analysis_advanced'>>>;
  analyzeSkinPro(image: Uint8Array, options?: ProOptions): Promise<Envelope<ProTask>>;
  createSkincareAdviceTask(proData: ProTask, options?: SkincareAdviceOptions): Promise<Envelope<QueuedTask<'skincare_recommendations'>>>;
  createFaceRatingTask(image: Uint8Array, options?: FaceRatingOptions): Promise<Envelope<QueuedTask<'face_rating'>>>;
  createAttractivenessTestTask(image: Uint8Array, options?: AttractivenessTestOptions): Promise<Envelope<QueuedTask<'attractiveness_test'>>>;
  getTaskStatus(taskId: string, options?: RequestOptions): Promise<Envelope<Task>>;
  getTaskResult(taskId: string, options?: RequestOptions): Promise<Envelope<CompletedTask>>;
  waitForTask(taskId: string, options?: PollOptions): Promise<Envelope<CompletedTask>>;
}
