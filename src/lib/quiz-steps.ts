// Every step of the retirement quiz, on every page that carries it (Chris, 2026-11-30: "A lot of ad spend and still haven't dialed
// in these leads", then "do it all"). Before this, the quiz's first two answers and every step on /annuity-calculator, /retirement,
// /retirement/quiz and /annuity-rates left no trace, so nobody could see where people stopped. One random id per page load, never
// tied to a person; each step is sent once to /api/retirement/events as event `quiz_step` with the page, the step's fixed key,
// whether the visit came from an ad and whether it is a phone. Never anything typed.

import type { QuizPage } from "@/lib/quiz";

export const QUIZ_STEP_KEYS = [
  "view",
  "retired",
  "worry",
  "goal",
  "money_location",
  "amount_tier",
  "age_or_term",
  "contact_view",
  "contact_typing",
  "contact_done",
  "phone_typing",
  "submit_click",
  "submitted",
  "error",
  "call_tap",
  "calendar_tap",
] as const;
export type QuizStepKey = (typeof QUIZ_STEP_KEYS)[number];
export type QuizStepLogger = (step: QuizStepKey) => void;

const ENDPOINT = "/api/retirement/events";

function randomId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** A logger for one page load. Each step is sent at most once; sending never throws and never makes the visitor wait. */
export function quizStepLogger(page: QuizPage, fromAd: boolean): QuizStepLogger {
  const sessionId = `quiz-${randomId()}`;
  const mobile = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
  const sent = new Set<QuizStepKey>();
  return (step) => {
    if (sent.has(step) || typeof window === "undefined") return;
    sent.add(step);
    const body = JSON.stringify({
      event_name: "quiz_step",
      session_id: sessionId,
      page_url: window.location.href.slice(0, 500),
      metadata: { page, step, from_ad: fromAd, mobile },
    });
    try {
      if (navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: "application/json" }))) return;
    } catch {
      // Fall through to fetch.
    }
    fetch(ENDPOINT, { method: "POST", body, headers: { "content-type": "application/json" }, keepalive: true }).catch(() => {});
  };
}
