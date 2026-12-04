import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useNavigate } from "react-router";
import { usePageTitle } from "../../app/usePageTitle.ts";
import { api, queryKeys } from "../../lib/api/client.ts";
import { ApiError, messageOf } from "../../lib/api/http.ts";
import { safeNext } from "../../lib/redirect.ts";
import { displayNameRule, emailRule, handleRule, passwordRule, type FieldRule } from "../../lib/validate.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Field } from "../../ui/Field.tsx";
import { Logo } from "../../ui/Logo.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";

type Mode = "signin" | "register";
type FieldName = "email" | "password" | "handle" | "displayName";
type Values = Record<FieldName, string>;

const RULES: Record<FieldName, FieldRule> = {
  email: emailRule,
  password: passwordRule,
  handle: handleRule,
  displayName: displayNameRule,
};

const FIELDS_BY_MODE: Record<Mode, readonly FieldName[]> = {
  signin: ["email", "password"],
  register: ["email", "handle", "displayName", "password"],
};

export function SignInPage() {
  const [mode, setMode] = useState<Mode>("signin");
  usePageTitle(mode === "signin" ? "Sign in" : "Create account");
  return (
    <main className="flex min-h-dvh flex-wrap items-center justify-center gap-10 px-5 py-10 md:gap-14 md:p-7">
      <div className="flex max-w-[520px] flex-[1_1_420px] flex-col gap-5 md:gap-6">
        <Logo size={56} />
        <h1 className="m-0 text-[40px] leading-[1.04] font-semibold tracking-[-0.03em] text-balance md:text-[56px]">
          A standing room for the people you trust.
        </h1>
        <p className="m-0 max-w-[44ch] text-lg leading-relaxed text-fg-soft">
          Contacts first. Rooms of up to eight. Voice, video, and screen share, with a written log that stays after the call.
        </p>
      </div>
      <AccountForm mode={mode} onMode={setMode} />
    </main>
  );
}

function AccountForm({ mode, onMode }: { readonly mode: Mode; readonly onMode: (mode: Mode) => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [values, setValues] = useState<Values>({ email: "", password: "", handle: "", displayName: "" });
  const [touched, setTouched] = useState<ReadonlySet<FieldName>>(new Set());
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const fieldRefs = useRef<Partial<Record<FieldName, HTMLInputElement | null>>>({});
  const fields = FIELDS_BY_MODE[mode];

  const errorFor = (name: FieldName): string | null => (touched.has(name) ? RULES[name](values[name]) : null);
  const touch = (name: FieldName) => setTouched((current) => new Set(current).add(name));
  const update = (name: FieldName, value: string) => setValues((current) => ({ ...current, [name]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTouched(new Set(fields));
    const firstInvalid = fields.find((name) => RULES[name](values[name]) !== null);
    if (firstInvalid !== undefined) {
      fieldRefs.current[firstInvalid]?.focus();
      return;
    }
    setBusy(true);
    setFailure(null);
    const email = values.email.trim().toLowerCase();
    try {
      if (mode === "register") {
        await api.register({ email, password: values.password, handle: values.handle, displayName: values.displayName.trim() });
      }
      await api.signIn(email, values.password);
      await client.invalidateQueries({ queryKey: queryKeys.account });
      void navigate(safeNext(window.location.search), { replace: true });
    } catch (error) {
      setFailure(failureMessage(error, mode));
      setBusy(false);
    }
  };

  const switchTo = (next: Mode) => {
    onMode(next);
    setFailure(null);
    setTouched(new Set());
  };

  return (
    <form
      aria-labelledby="account-heading"
      noValidate
      onSubmit={(event) => void submit(event)}
      className="flex w-full max-w-[420px] flex-[0_1_420px] flex-col gap-[18px] rounded-shell border border-white/9 bg-[rgb(12_13_20/0.82)] p-6 shadow-[var(--shadow-shell)] backdrop-blur-2xl md:p-[34px]"
    >
      <ModeTabs mode={mode} onMode={switchTo} />
      <h2 id="account-heading" className="m-0 text-2xl font-semibold">
        {mode === "signin" ? "Welcome back" : "Create your account"}
      </h2>
      <div id="account-panel" role="tabpanel" aria-labelledby={`tab-${mode}`} className="flex flex-col gap-[18px]">
        <Field
          ref={(element) => {
            fieldRefs.current.email = element;
          }}
          label="Email"
          type="email"
          autoComplete="email"
          inputMode="email"
          placeholder="you@example.com"
          value={values.email}
          onChange={(event) => update("email", event.target.value)}
          onBlur={() => touch("email")}
          error={errorFor("email")}
          maxLength={254}
          required
        />
        {mode === "register" ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
              ref={(element) => {
                fieldRefs.current.handle = element;
              }}
              label="Handle"
              placeholder="mira_k"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={values.handle}
              onChange={(event) => update("handle", event.target.value.toLowerCase())}
              onBlur={() => touch("handle")}
              error={errorFor("handle")}
              hint="Permanent. a-z, 0-9, _"
              maxLength={20}
              required
            />
            <Field
              ref={(element) => {
                fieldRefs.current.displayName = element;
              }}
              label="Display name"
              placeholder="Mira"
              autoComplete="nickname"
              value={values.displayName}
              onChange={(event) => update("displayName", event.target.value)}
              onBlur={() => touch("displayName")}
              error={errorFor("displayName")}
              maxLength={40}
              required
            />
          </div>
        ) : null}
        <div className="relative">
          <Field
            ref={(element) => {
              fieldRefs.current.password = element;
            }}
            label="Password"
            type={showPassword ? "text" : "password"}
            autoComplete={mode === "signin" ? "current-password" : "new-password"}
            placeholder="10 characters or more"
            value={values.password}
            onChange={(event) => update("password", event.target.value)}
            onBlur={() => touch("password")}
            error={errorFor("password")}
            maxLength={200}
            required
          />
          <button
            type="button"
            onClick={() => setShowPassword((shown) => !shown)}
            aria-pressed={showPassword}
            className="absolute top-[30px] right-2 h-9 cursor-pointer rounded-chip px-2.5 text-xs font-semibold text-fg-soft hover:bg-wash-strong hover:text-white"
          >
            {showPassword ? "Hide" : "Show"}
            <span className="sr-only"> password</span>
          </button>
        </div>
        {failure === null ? null : <ErrorNote>{failure}</ErrorNote>}
        <Button type="submit" tone="primary" size="lg" busy={busy} className="w-full">
          {mode === "signin" ? "Sign in" : "Create account"}
        </Button>
        <p className="m-0 text-[13px] text-muted">Your email is never shown in search.</p>
      </div>
    </form>
  );
}

const MODES: readonly { readonly mode: Mode; readonly label: string }[] = [
  { mode: "signin", label: "Sign in" },
  { mode: "register", label: "Create account" },
];

function ModeTabs({ mode, onMode }: { readonly mode: Mode; readonly onMode: (mode: Mode) => void }) {
  const refs = useRef<Partial<Record<Mode, HTMLButtonElement | null>>>({});
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next: Mode = mode === "signin" ? "register" : "signin";
    onMode(next);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label="Account" className="flex gap-1.5 rounded-control bg-wash-strong p-1" onKeyDown={onKey}>
      {MODES.map((tab) => {
        const selected = tab.mode === mode;
        return (
          <button
            key={tab.mode}
            ref={(element) => {
              refs.current[tab.mode] = element;
            }}
            id={`tab-${tab.mode}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls="account-panel"
            tabIndex={selected ? 0 : -1}
            onClick={() => onMode(tab.mode)}
            className={cx(
              "flex-1 cursor-pointer rounded-[10px] p-2.5 text-sm font-semibold transition-colors duration-150",
              selected ? "bg-pearl text-on-pearl" : "text-muted hover:text-white",
            )}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

function failureMessage(error: unknown, mode: Mode): string {
  if (error instanceof ApiError && error.status === 401 && mode === "signin") return "That email and password do not match an account.";
  if (error instanceof ApiError && error.status === 409) return error.message;
  return messageOf(error);
}
