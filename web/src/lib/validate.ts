// Field rules mirror the server (tasks/plan.md "Field rules"). The server stays the authority;
// these checks only save a round trip and give the person a precise message.

export const EMAIL_MAX = 254;
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 200;
export const DISPLAY_NAME_MAX = 40;
export const ROOM_NAME_MAX = 60;
export const SEARCH_MAX = 40;

const HANDLE_PATTERN = /^[a-z0-9_]{3,20}$/;

/** Returns an error message, or null when the value is acceptable. */
export type FieldRule = (raw: string) => string | null;

export const handleRule: FieldRule = (raw) =>
  HANDLE_PATTERN.test(raw) ? null : "Use 3 to 20 characters: lowercase letters, digits, or underscore.";

export const passwordRule: FieldRule = (raw) =>
  raw.length >= PASSWORD_MIN && raw.length <= PASSWORD_MAX ? null : "Use 10 to 200 characters.";

export const displayNameRule: FieldRule = (raw) => {
  const length = raw.trim().length;
  return length >= 1 && length <= DISPLAY_NAME_MAX ? null : "Use 1 to 40 characters.";
};

export const roomNameRule: FieldRule = (raw) => {
  const length = raw.trim().length;
  return length >= 1 && length <= ROOM_NAME_MAX ? null : "Use 1 to 60 characters.";
};

export const emailRule: FieldRule = (raw) => {
  const email = raw.trim();
  const at = email.indexOf("@");
  const shaped = at > 0 && at === email.lastIndexOf("@") && at < email.length - 1;
  return shaped && email.length <= EMAIL_MAX && !/\s/.test(email) ? null : "Enter an email like name@example.com.";
};
