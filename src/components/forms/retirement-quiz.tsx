"use client";

import Image from "next/image";
import { useActionState, useEffect, useRef, useState } from "react";
import { ArrowLeft, CalendarCheck, CheckCircle2, Lock, Phone } from "lucide-react";
import { trackEvent } from "@/lib/analytics";
import { formStepReporter, type FormStepReporter } from "@/lib/form-steps";
import { quizStepLogger, type QuizStepKey, type QuizStepLogger } from "@/lib/quiz-steps";
import { RETIREMENT_ADVISOR_NPN, RETIREMENT_LICENSED_STATES, SITE, licensedStatesText } from "@/lib/site";
import { reportFormSubmit } from "@/lib/google-ads";
import { keepValuesOnSubmit } from "@/lib/forms/keep-values";
import {
  ESTIMATE_AGE_BANDS,
  GROWTH_TERMS,
  INDEXED_TERMS,
  protectEstimate,
  type EstimateGoal,
} from "@/lib/estimates/income-estimate";
import { QUIZ_MONEY_LOCATIONS, QUIZ_RETIRED, QUIZ_WORRIES, type QuizPage } from "@/lib/quiz";
import { RETIREMENT_SCHEDULER_URLS } from "@/lib/constants/retirement";
import { PROTECT_AMOUNT_TIERS, PROTECT_CONSENT_TEXT } from "@/lib/validation/forms";
import { submitProtectRequest, type ProtectRequestState } from "@/server/actions/protect-request";
import { sendQuizProspect } from "@/server/actions/quiz-prospect";
import { Field, type ProtectTracking } from "@/components/forms/protect-form";
import { SubmitButton } from "@/components/forms/submit-button";

/**
 * The retirement quiz (Chris, 2026-11-24: "how the questions are laid out", then "yes build it"; src/lib/quiz.ts). One question a
 * screen, every answer a big tap that moves on by itself, a progress bar, and one line under each question, beside the advisor's photo, on why
 * it is asked. The last two screens are /protect's contact step, asking the same things under the same consent but split in two (first name, last name
 * and email, then phone and ZIP), no figure on the page and the estimate by text only (so a fake phone number gets no estimate). It submits through
 * /protect's action, which works the estimate out again on the server.
 * Steps are counted with trackEvent only (quiz_step, quiz_submit, quiz_error). They are not sent to Endless One's form-steps yet: that
 * feed is /protect's, and mixing the quiz into it would muddy its numbers until Endless One knows the quiz as its own page.
 */

// The contact fields, and how a quiz field is named in /protect's step report (Endless One accepts only its fixed list).
const CONTACT_FIELDS = new Set(["first_name", "last_name", "email", "phone", "zip_code"]);
const STEP_FIELDS = new Set(["amount_tier", "full_name", "phone", "email", "zip_code", "best_time_to_contact", "consent_tcpa"]);
const stepField = (name: string) =>
  name === "first_name" || name === "last_name" ? "full_name" : STEP_FIELDS.has(name) ? name : "form";

// The calendar link after a request (PR 30 review, 2026-11-25): it carries the request's id in utm_content, as the old embedded
// scheduler on /retirement did, and the tap is logged against the request, so a booking can be tied to its lead.
function schedulerUrl(requestId: string | undefined, page: QuizPage) {
  const url = new URL(RETIREMENT_SCHEDULER_URLS.phone);
  url.searchParams.set("utm_source", "rare_legacy_website");
  url.searchParams.set("utm_medium", "quiz");
  url.searchParams.set("utm_campaign", page);
  if (requestId) url.searchParams.set("utm_content", requestId);
  return url.toString();
}

function logScheduleClick(requestId: string | undefined, page: QuizPage) {
  if (!requestId) return;
  const body = JSON.stringify({
    // The table's event_name check constraint has no schedule event, so a calendar click is
    // logged as meeting_option_click with action "schedule" (no schema change needed).
    event_name: "meeting_option_click",
    request_id: requestId,
    session_id: `quiz:${requestId}`,
    page_url: window.location.href.slice(0, 500),
    metadata: { page, action: "schedule" },
  });
  try {
    if (navigator.sendBeacon?.("/api/retirement/events", new Blob([body], { type: "application/json" }))) return;
  } catch {
    // Fall through to fetch.
  }
  fetch("/api/retirement/events", { method: "POST", body, headers: { "content-type": "application/json" }, keepalive: true }).catch(() => {});
}

type Choice = readonly [string, string, ...unknown[]];

const GOALS = [
  ["income", "Guaranteed income for life"],
  ["growth", "Growing my money at a fixed rate"],
  ["indexed", "Growing my money with no market losses"],
] as const;

type StepKey = "retired" | "worry" | "goal" | "money_location" | "amount_tier" | "age_or_term" | "contact" | "phone";
type QuestionKey = Exclude<StepKey, "contact" | "phone">;

/** Room kept above the card for the sticky header (about 65px on phones, 81px on desktop). */
const HEADER_CLEARANCE = 96;

const initialState: ProtectRequestState = { ok: false, message: "" };

export function RetirementQuiz({
  page,
  tracking,
  title,
  intro,
  goal: fixedGoal,
  advisor,
}: {
  page: QuizPage;
  tracking: ProtectTracking;
  /** The heading above the first question; the page's own h1 sits elsewhere on pages that have one. */
  title: string;
  intro: string;
  /** When the page already answers "what matters most" (the rates page is about fixed rates), that question is skipped. */
  goal?: EstimateGoal;
  advisor: { name: string; title: string; photo?: string };
}) {
  const [state, action] = useActionState(submitProtectRequest, initialState);
  const [answers, setAnswers] = useState<Record<string, string>>(fixedGoal ? { goal: fixedGoal } : {});
  const [index, setIndex] = useState(0);
  // Read once in the browser when the quiz opens, and written into the form's hidden fields as it is sent.
  const meta = useRef({ started_at: "", landing_page: "", referrer: "" });
  // On /protect the quiz reports the same steps the old one-screen form did (Chris, 2026-11-24, of /protect: "it was suppose to be
  // built out like the quiz ... not one single form"), so Endless One's ad drop-off report keeps counting the same way.
  const reportRef = useRef<FormStepReporter | null>(null);
  const report: FormStepReporter = (stepName, detail) => reportRef.current?.(stepName, detail);
  // Every step on every quiz page (src/lib/quiz-steps.ts), so the drop-off can be seen per question and per page.
  const stepsRef = useRef<QuizStepLogger | null>(null);
  const logStep = (key: QuizStepKey) => stepsRef.current?.(key);
  const estimateReported = useRef(false);
  const contactRef = useRef<{ email: string; phone: string } | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  // The email the prospect was last sent for, so Back and Continue again does not send the same person twice.
  const prospectFor = useRef("");
  // False until the visitor moves between screens, so opening the page never scrolls or takes focus.
  const moved = useRef(false);

  const goal: EstimateGoal = answers.goal === "growth" || answers.goal === "indexed" ? answers.goal : "income";
  const order: StepKey[] = [
    "retired",
    "worry",
    ...(fixedGoal ? [] : (["goal"] as const)),
    "money_location",
    "amount_tier",
    "age_or_term",
    // Two contact screens (Chris, 2026-11-24: "i thought we were not going to ask for the email and phone in the same form"): name and
    // email first, then phone, ZIP and the consent. One form and one send, at the end of the second screen.
    "contact",
    "phone",
  ];
  const step = order[Math.min(index, order.length - 1)];
  const age = goal === "income" ? answers.age_or_term : undefined;
  const term = goal === "income" ? undefined : answers.age_or_term;
  const figures = protectEstimate(goal, answers.amount_tier, age, term);

  useEffect(() => {
    meta.current = { started_at: String(Date.now()), landing_page: window.location.href, referrer: document.referrer };
    trackEvent("quiz_start", { page });
    if (page === "protect") {
      reportRef.current = formStepReporter(Boolean(tracking.gclid || tracking.gbraid || tracking.wbraid));
      reportRef.current("view");
    }
    // Only on load: the click ids do not change during the visit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  const hasEstimate = figures !== null;
  useEffect(() => {
    if (!hasEstimate || estimateReported.current) return;
    estimateReported.current = true;
    reportRef.current?.("estimate", goal);
  }, [hasEstimate, goal]);

  useEffect(() => {
    if (state.ok) {
      trackEvent("quiz_submit", { page });
      if (contactRef.current) reportFormSubmit(contactRef.current);
      contactRef.current = null;
      reportRef.current?.("submitted");
      stepsRef.current?.("submitted");
    } else if (state.message) {
      trackEvent("quiz_error", { page });
      stepsRef.current?.("error");
      const fields = Object.keys(state.fieldErrors ?? {}).map(stepField);
      for (const field of fields.length ? fields : ["form"]) reportRef.current?.("server_error", field);
    }
  }, [state, page]);

  const go = (next: number) => {
    moved.current = true;
    setIndex(next);
  };

  // After a new screen is on the page, move focus to its question for screen readers and keyboards. The focus must not scroll: the
  // browser would put the question at the very top, under the sticky header (Chris, 2026-11-24: "rare legacy and phone number seem to
  // be cutting into the form"). Instead the card is brought just below the header, and only when it is not already in view there.
  useEffect(() => {
    if (!moved.current) return;
    headingRef.current?.focus({ preventScroll: true });
    const card = cardRef.current;
    if (!card) return;
    const top = card.getBoundingClientRect().top;
    if (top < HEADER_CLEARANCE || top > window.innerHeight / 2) {
      window.scrollTo({ top: Math.max(0, window.scrollY + top - HEADER_CLEARANCE) });
    }
  }, [index]);

  useEffect(() => {
    stepsRef.current = quizStepLogger(page, Boolean(tracking.gclid || tracking.gbraid || tracking.wbraid));
    stepsRef.current("view");
    // Only on load, as above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  useEffect(() => {
    if (step === "contact") stepsRef.current?.("contact_view");
  }, [step]);

  const pick = (key: QuestionKey, value: string) => {
    setAnswers((current) => {
      // A different goal asks a different last question (age, or years), so an old answer to it no longer fits.
      const next = { ...current, [key]: value };
      if (key === "goal" && current.goal !== value) delete next.age_or_term;
      return next;
    });
    trackEvent("quiz_step", { page, step: key });
    logStep(key);
    if (key === "goal") report("goal_change", value);
    if (key === "amount_tier") report("amount", value);
    if (key === "age_or_term") report("age_or_term");
    go(index + 1);
  };

  if (state.ok) {
    return (
      <div className="rounded-2xl bg-white p-6 text-[#050505] shadow-xl sm:p-8" role="status">
        <CheckCircle2 aria-hidden="true" className="h-10 w-10 text-brand-black-500" />
        <h2 className="font-premium mt-4 text-2xl font-semibold">Request received</h2>
        <p className="mt-2 text-base leading-7 text-neutral-700">{state.message}</p>
        <p className="mt-4 text-sm leading-6 text-neutral-700">
          Want to pick the time yourself? Choose a slot on {advisor.name}&apos;s calendar and skip the back and forth.
        </p>
        <a
          className="gold-gradient-button mt-4 inline-flex h-12 items-center gap-2 rounded-full px-6 text-sm font-bold"
          href={schedulerUrl(state.requestId, page)}
          rel="noopener"
          target="_blank"
          data-track="quiz_schedule_click"
          onClick={() => logScheduleClick(state.requestId, page)}
        >
          <CalendarCheck aria-hidden="true" className="h-4 w-4" />
          Pick a time for my call
        </a>
      </div>
    );
  }

  const error = (name: string) =>
    state.fieldErrors?.[name] ? <span className="mt-1 block text-xs text-red-700">{state.fieldErrors[name]}</span> : null;

  const questions: Record<QuestionKey, { question: string; why: string; choices: readonly Choice[] }> = {
    retired: {
      question: "Are you retired?",
      why: "Your timeline changes which options are worth comparing.",
      choices: QUIZ_RETIRED,
    },
    worry: {
      question: "What worries you most about retirement?",
      why: "There is no wrong answer. It tells us where to start the conversation.",
      choices: QUIZ_WORRIES,
    },
    goal: {
      question: "If you had to pick one, what matters most?",
      why: "Each of these points to a different kind of annuity.",
      choices: GOALS,
    },
    money_location: {
      question: "Where is the money you're thinking about right now?",
      why: "A rollover, a maturing CD and a transfer each work a little differently.",
      choices: QUIZ_MONEY_LOCATIONS,
    },
    amount_tier: {
      question: "About how much are you looking to protect?",
      why: "A rough figure is fine. Every amount gets a real answer.",
      choices: PROTECT_AMOUNT_TIERS,
    },
    age_or_term:
      goal === "income"
        ? {
            question: "How old are you?",
            why: "Lifetime income depends heavily on the age it starts.",
            choices: [["under_55", "Under 55"], ...ESTIMATE_AGE_BANDS],
          }
        : {
            question: goal === "indexed" ? "How many years could this money stay put?" : "How long would you lock in a rate?",
            why: "Longer terms usually pay more, but your money is committed for that long.",
            choices: goal === "indexed" ? INDEXED_TERMS : GROWTH_TERMS,
          },
  };

  const total = order.length;
  const current = step === "contact" || step === "phone" ? null : questions[step];
  const onPhone = step === "phone";

  return (
    <div ref={cardRef} data-quiz-card className="rounded-2xl bg-white p-6 text-[#050505] shadow-xl sm:p-8">
      <div className="flex items-center gap-3">
        {index > 0 ? (
          <button
            type="button"
            onClick={() => go(index - 1)}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-neutral-300 text-neutral-700 hover:border-brand-black-500"
            aria-label="Back to the previous question"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          </button>
        ) : null}
        <div
          className="h-2 flex-1 overflow-hidden rounded-full bg-neutral-200"
          role="progressbar"
          aria-label="Quiz progress"
          aria-valuemin={1}
          aria-valuemax={total}
          aria-valuenow={index + 1}
        >
          <div className="gold-gradient h-full rounded-full transition-all" style={{ width: `${((index + 1) / total) * 100}%` }} />
        </div>
        <span className="shrink-0 text-xs font-medium text-neutral-500">
          {index + 1} of {total}
        </span>
      </div>

      {index === 0 ? (
        <div className="mt-6">
          <p className="font-premium text-2xl font-semibold leading-tight sm:text-3xl">{title}</p>
          <p className="mt-2 text-base leading-6 text-neutral-600">{intro}</p>
          {/* Who the visitor is dealing with, before the first tap (2026-11-30 ads report: Christian's photo, states and NPN sat
              about 5,000 px down the page on a phone). */}
          <div className="mt-4 flex items-center gap-3">
            {advisor.photo ? (
              <Image
                alt={`${advisor.name}, ${advisor.title}`}
                className="h-11 w-11 shrink-0 rounded-full object-cover"
                height={88}
                src={advisor.photo}
                width={88}
              />
            ) : null}
            <p className="text-sm leading-5 text-neutral-700">
              <span className="font-semibold text-[#050505]">{advisor.name}</span>, licensed in{" "}
              <span title={licensedStatesText()}>{RETIREMENT_LICENSED_STATES.length} states</span> · NPN {RETIREMENT_ADVISOR_NPN}
            </p>
          </div>
        </div>
      ) : null}

      {current ? (
        <fieldset className="mt-6">
          <legend className="w-full">
            <h2 ref={headingRef} tabIndex={-1} className="text-xl font-semibold leading-snug outline-none sm:text-2xl">
              {current.question}
            </h2>
          </legend>
          <div className="mt-4 grid gap-2">
            {current.choices.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={answers[step] === value}
                onClick={() => pick(step as QuestionKey, value)}
                className="flex min-h-14 items-center rounded-xl border border-neutral-300 px-4 py-3 text-left text-lg font-medium transition hover:border-brand-black-500 aria-pressed:border-brand-black-500 aria-pressed:bg-brand-cream-50"
              >
                {label}
              </button>
            ))}
          </div>
          <AdvisorLine advisor={advisor} text={current.why} />
        </fieldset>
      ) : (
        <form
          className="mt-6 space-y-5"
          onFocusCapture={(event) => {
            const name = (event.target as EventTarget as HTMLInputElement).name;
            if (CONTACT_FIELDS.has(name)) report("contact_start");
            if (name === "phone" || name === "zip_code") logStep("phone_typing");
            else if (CONTACT_FIELDS.has(name)) logStep("contact_typing");
          }}
          onChangeCapture={(event) => {
            const field = event.target as EventTarget as HTMLInputElement;
            if (field.name === "consent_tcpa" && field.checked) report("consent");
          }}
          onClickCapture={(event) => {
            if ((event.target as HTMLElement).closest('button[type="submit"]')) {
              report("submit_click");
              logStep("submit_click");
            }
          }}
          onInvalidCapture={(event) => {
            // The browser's own required check stops the send without telling the server; keep which field, never its value.
            report("blocked", stepField((event.target as EventTarget as HTMLInputElement).name || "form"));
          }}
          onSubmit={(event) => {
            for (const [name, value] of Object.entries(meta.current)) {
              const field = event.currentTarget.elements.namedItem(name);
              if (field instanceof HTMLInputElement) field.value = value;
            }
            const typed = (name: string) => {
              const field = event.currentTarget.elements.namedItem(name);
              return field instanceof HTMLInputElement ? field.value.trim() : "";
            };
            const fullName = event.currentTarget.elements.namedItem("full_name");
            if (fullName instanceof HTMLInputElement) fullName.value = `${typed("first_name")} ${typed("last_name")}`.trim();
            const data = new FormData(event.currentTarget);
            contactRef.current = { email: String(data.get("email") ?? ""), phone: String(data.get("phone") ?? "") };
            keepValuesOnSubmit(action)(event);
          }}
        >
          <h2 ref={headingRef} tabIndex={-1} className="text-xl font-semibold leading-snug outline-none sm:text-2xl">
            {onPhone
              ? figures
                ? "Last step. Where should we text your estimate?"
                : `Last step. What's the best number for ${advisor.name.split(" ")[0]} to call?`
              : figures
                ? "Your estimate is ready. Who should we send it to?"
                : `Your answers are in. Who should ${advisor.name.split(" ")[0]} ask for?`}
          </h2>

          {/* The screen where most quiz takers stopped (2026-11-25 to 11-29: 14 of 15 ad visitors who answered every question left here
              without typing). It now says who will call and why, with his photo, and offers the call itself as the other way in. */}
          <AdvisorPromise advisor={advisor} estimate={Boolean(figures)} />

          {/* Both screens stay in the form so nothing typed is lost going back and forth; only one shows at a time. */}
          <div className={onPhone ? "hidden" : "space-y-5"}>
            {/* First and last name are their own boxes (Chris, 2026-11-24: "first and last name should be different fields"). The
                request still carries one full_name, joined as the form is sent, so /protect's server check is unchanged. */}
            {/* Side by side on phones too, so the email and Continue sit higher on the first screen. */}
            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              <Field label="First name" name="first_name" autoComplete="given-name" maxLength={80} required error={null} />
              <Field label="Last name" name="last_name" autoComplete="family-name" maxLength={80} required error={error("full_name")} />
            </div>
            <input type="hidden" name="full_name" />
            <Field label="Email" name="email" type="email" autoComplete="email" required error={error("email")} />
            <button
              type="button"
              className="gold-gradient-button h-12 w-full rounded-xl px-5 text-sm font-semibold"
              onClick={(event) => {
                // The browser's own checks on this screen's two fields, since the form is not sent yet.
                const form = event.currentTarget.form;
                const fields = ["first_name", "last_name", "email"].map((name) => form?.elements.namedItem(name));
                for (const field of fields) if (field instanceof HTMLInputElement && !field.reportValidity()) return;
                // A name and an email are enough to keep them as a prospect if they stop here (src/server/actions/quiz-prospect.ts).
                // Sent once for an email, never waited on, and it does nothing unless the server has it switched on.
                if (form) {
                  for (const [name, value] of Object.entries(meta.current)) {
                    const field = form.elements.namedItem(name);
                    if (field instanceof HTMLInputElement) field.value = value;
                  }
                  const data = new FormData(form);
                  const email = String(data.get("email") ?? "").trim().toLowerCase();
                  if (email && prospectFor.current !== email) {
                    prospectFor.current = email;
                    void sendQuizProspect(data).catch(() => {});
                  }
                }
                trackEvent("quiz_step", { page, step: "contact" });
                logStep("contact_done");
                go(index + 1);
              }}
            >
              Continue
            </button>
            <p className="text-xs leading-5 text-neutral-500">
              Continue saves your name and email, so an advisor can follow up by email if you stop here.
            </p>
          </div>

          <a
            href={SITE.phone.href}
            onClick={() => {
              logStep("call_tap");
              trackEvent("quiz_call_tap", { page });
            }}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-neutral-300 px-5 text-sm font-semibold text-[#050505] hover:border-brand-black-500"
          >
            <Phone aria-hidden="true" className="h-4 w-4" />
            Call now: {SITE.phone.display}
          </a>
          {/* Booking before the form (2026-11-30 ads report: the calendar only appeared after submitting). Zoom's scheduler refuses to
              load inside another page (401 in a frame, checked 11-30), so it opens on its own; it asks for the name and email itself. */}
          <a
            href={schedulerUrl(undefined, page)}
            rel="noopener"
            target="_blank"
            onClick={() => {
              logStep("calendar_tap");
              trackEvent("quiz_calendar_tap", { page });
            }}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-neutral-300 px-5 text-sm font-semibold text-[#050505] hover:border-brand-black-500"
          >
            <CalendarCheck aria-hidden="true" className="h-4 w-4" />
            Pick a time on his calendar
          </a>

          <div className={onPhone ? "space-y-5" : "hidden"}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Mobile phone" name="phone" type="tel" autoComplete="tel" required error={error("phone")} />
              <Field label="ZIP code" name="zip_code" inputMode="numeric" autoComplete="postal-code" pattern="\d{5}(-\d{4})?" title="5-digit ZIP code" required error={error("zip_code")} />
            </div>
            <label className="flex gap-3 text-xs leading-5 text-neutral-600">
              <input className="mt-0.5 h-4 w-4 shrink-0 accent-brand-black-500" name="consent_tcpa" type="checkbox" required />
              <span>{PROTECT_CONSENT_TEXT}</span>
            </label>
            {error("consent_tcpa")}
            {error("amount_tier")}
            {/* A name or email the server refuses is on the screen before this one, so its message shows here too (Back fixes it). */}
            {error("full_name")}
            {error("email")}
          </div>

          <input type="hidden" name="quiz_page" value={page} />
          <input type="hidden" name="started_at" />
          <input type="hidden" name="landing_page" />
          <input type="hidden" name="referrer" />
          <input type="hidden" name="goal" value={goal} />
          <input type="hidden" name="amount_tier" value={answers.amount_tier ?? ""} />
          <input type="hidden" name="retired" value={answers.retired ?? ""} />
          <input type="hidden" name="worry" value={answers.worry ?? ""} />
          <input type="hidden" name="money_location" value={answers.money_location ?? ""} />
          {/* "Under 55" is asked but is not one of the estimate's age bands, so it is not sent: the request simply has no estimate. */}
          {age && age !== "under_55" ? <input type="hidden" name="age_band" value={age} /> : null}
          {term ? <input type="hidden" name="term_years" value={term} /> : null}
          {Object.entries(tracking).map(([name, value]) => (value ? <input key={name} type="hidden" name={name} value={value} /> : null))}
          <div aria-hidden="true" className="absolute left-[-10000px] h-px w-px overflow-hidden">
            <label>
              Website
              <input name="website" tabIndex={-1} autoComplete="off" />
            </label>
          </div>

          {state.message && !state.ok ? (
            <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">
              {state.message}
            </p>
          ) : null}

          <div className={onPhone ? "space-y-5" : "hidden"}>
            <SubmitButton>{figures ? "Text me my estimate" : "Request my free review"}</SubmitButton>
          </div>
          <p className="flex items-center gap-2 text-xs text-neutral-500">
            <Lock aria-hidden="true" className="h-3.5 w-3.5" />
            Free and no obligation. Your information is never sold.
          </p>
        </form>
      )}
    </div>
  );
}

/**
 * On the contact screens: who will call, and what for, in one short row so the fields stay on the first phone screen. No figures and
 * no promise of a result; with an estimate it carries the estimate's own caveat (it used to be a separate card).
 */
function AdvisorPromise({ advisor, estimate }: { advisor: { name: string; title: string; photo?: string }; estimate: boolean }) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-[#F7F5EF] px-3 py-2.5">
      {advisor.photo ? (
        <Image
          alt={`${advisor.name}, ${advisor.title}`}
          className="h-11 w-11 shrink-0 rounded-full object-cover"
          height={88}
          src={advisor.photo}
          width={88}
        />
      ) : null}
      <p className="text-sm leading-5 text-neutral-700">
        {estimate ? (
          <>
            <span className="font-semibold text-[#050505]">{advisor.name}</span>, a licensed advisor, texts your estimate and
            compares options from dozens of insurers. A rough illustration, not a quote.
          </>
        ) : (
          <>
            <span className="font-semibold text-[#050505]">{advisor.name}</span>, a licensed advisor, compares options from dozens of
            insurers and goes over them with you on a short, free call.
          </>
        )}{" "}
        No obligation.
      </p>
    </div>
  );
}

function AdvisorLine({ advisor, text }: { advisor: { name: string; title: string; photo?: string }; text: string }) {
  return (
    <div className="mt-5 flex items-center gap-3 rounded-xl bg-[#F7F5EF] px-4 py-3">
      {advisor.photo ? (
        <Image
          alt={`${advisor.name}, ${advisor.title}`}
          className="h-10 w-10 shrink-0 rounded-full object-cover"
          height={80}
          src={advisor.photo}
          width={80}
        />
      ) : null}
      <p className="text-base leading-6 text-neutral-700">{text}</p>
    </div>
  );
}
