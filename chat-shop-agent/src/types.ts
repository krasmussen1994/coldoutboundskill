export type ShopStatus =
  | "ok"
  | "no_chat"
  | "email_gate"
  | "consent_gate"
  | "blocked"
  | "timeout"
  | "error";

export interface ShopRequest {
  domain: string;
  brand: string;
  q1: string;
  q2: string;
  callback_url?: string;
  row_id?: string;
}

/** Where a reported answer's text came from. Only "dom" is read straight off the page. */
export type AnswerSource = "dom" | "ocr" | "none";

export interface AnswerEvidence {
  /** The exact question we typed. */
  question: string;
  /** Verbatim reply text, or null when there was no reply we could capture. */
  answer: string | null;
  source: AnswerSource;
  /** Reply as cut from the page before the speaker label / timestamp were removed, for audit. */
  raw_reply: string | null;
  /** Screenshot of the chat panel taken once the reply stopped changing. */
  screenshot: string | null;
  /** Seconds from pressing send until the reply stopped changing. */
  reply_seconds: number | null;
  /** True when the 45s cap ended the wait while the text was still changing. */
  hit_wait_cap: boolean;
  /** Links and buttons that appeared in the chat after we sent (reply CTAs like "Book a demo", plus widget chrome). Never clicked. */
  reply_links: { text: string; href: string | null }[];
}

export interface ShopResult {
  job_id: string;
  row_id: string | null;
  domain: string;
  brand: string;
  run_at: string;
  entry_path: string[];
  chat_found: boolean;
  chat_vendor_guess: string | null;
  availability_banner: string | null;
  q1_answer: string | null;
  q2_answer: string | null;
  screenshots: string[];
  status: ShopStatus;
  error_detail?: string;
  /** Everything below is extra evidence beyond the brief's callback shape. */
  evidence: {
    q1: AnswerEvidence | null;
    q2: AnswerEvidence | null;
    /** Full chat transcript as read from the page after the last reply. */
    transcript: string | null;
    /** One screenshot per page visited, so no_chat results can be checked. */
    page_screenshots: { url: string; screenshot: string | null }[];
    /** Text shown before we typed anything (greeting, consent line, gate). */
    pre_send_text: string | null;
    /** Browserbase session replay, when running on Browserbase. */
    session_url: string | null;
    /** Odd things the agent saw, recorded without interpretation. */
    notes: string[];
  };
  cost: {
    browser_seconds: number;
    llm_calls: number;
    llm_input_tokens: number;
    llm_output_tokens: number;
    estimated_usd: number;
  };
}

export interface Job {
  id: string;
  request: ShopRequest;
  state: "queued" | "running" | "done";
  created_at: string;
  result: ShopResult | null;
  callback: { url: string | null; delivered: boolean; attempts: number; last_error: string | null };
}
