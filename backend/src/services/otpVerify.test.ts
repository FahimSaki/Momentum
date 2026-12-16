import { test } from "node:test";
import assert from "node:assert/strict";
import { respondOtpFailure, OTP_MAX_ATTEMPTS } from "./otpVerify";

const fakeRes = (): any => {
  const r: any = {
    statusCode: 0,
    body: undefined,
    status(c: number) {
      r.statusCode = c;
      return r;
    },
    json(b: unknown) {
      r.body = b;
      return r;
    },
  };
  return r;
};

test("the attempt cap is 5", () => {
  assert.equal(OTP_MAX_ATTEMPTS, 5);
});

test("a locked code answers 429 and tells the user to request a new one", () => {
  const res = fakeRes();
  respondOtpFailure(res, "locked");
  assert.equal(res.statusCode, 429);
  assert.match(res.body.message, /new code/i);
});

test("invalid, expired and missing codes answer 400", () => {
  for (const result of ["invalid", "expired", "missing"] as const) {
    const res = fakeRes();
    respondOtpFailure(res, result);
    assert.equal(res.statusCode, 400, result);
  }
});
