import { createHash, timingSafeEqual } from "crypto";
import { Response } from "express";
import { Types } from "mongoose";
import User from "../models/User";

export const OTP_MAX_ATTEMPTS = 5;
export type OtpKind =
  | "emailVerification"
  | "twoFactor"
  | "passwordReset"
  | "passwordChange"
  | "deleteAccount";
export type OtpResult = "ok" | "missing" | "expired" | "invalid" | "locked";

const FIELDS: Record<OtpKind, [string, string]> = {
  emailVerification: ["emailVerificationCode", "emailVerificationExpires"],
  twoFactor: ["twoFactorCode", "twoFactorExpires"],
  passwordReset: ["passwordResetCode", "passwordResetExpires"],
  passwordChange: ["passwordChangeCode", "passwordChangeExpires"],
  deleteAccount: ["deleteAccountCode", "deleteAccountExpires"],
};

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Counts the attempt atomically BEFORE comparing, so parallel guesses can't exceed the cap. */
export async function verifyOtp(
  userId: Types.ObjectId | string,
  kind: OtpKind,
  submitted: string,
): Promise<OtpResult> {
  const [codeField, expField] = FIELDS[kind];
  const user = await User.findByIdAndUpdate(
    userId,
    { $inc: { [`otpAttempts.${kind}`]: 1 } },
    { new: true },
  )
    .select(`+${codeField} +${expField} otpAttempts`)
    .lean<any>();
  if (!user) return "missing";

  const code: string | undefined = user[codeField];
  const expires: Date | undefined = user[expField];
  const attempts: number = user.otpAttempts?.[kind] ?? 0;

  if (!code || !expires) return "missing";
  if (new Date() > expires) return "expired";
  if (attempts > OTP_MAX_ATTEMPTS) return "locked";

  if (!timingSafeEqual(digest(code), digest(submitted.trim()))) {
    if (attempts >= OTP_MAX_ATTEMPTS) {
      await User.findByIdAndUpdate(userId, {
        $unset: { [codeField]: 1, [expField]: 1 },
      });
      return "locked";
    }
    return "invalid";
  }
  return "ok";
}

export function respondOtpFailure(
  res: Response,
  result: Exclude<OtpResult, "ok">,
): void {
  const map = {
    missing: [400, "No code found. Please request a new one."],
    expired: [400, "Code expired. Please request a new one."],
    invalid: [400, "Invalid code"],
    locked: [429, "Too many incorrect attempts. Please request a new code."],
  } as const;
  const [status, message] = map[result];
  res.status(status).json({ message });
}
