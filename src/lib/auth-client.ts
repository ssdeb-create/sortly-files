import { createAuthClient } from "@neon/auth";
import { BetterAuthReactAdapter } from "@neon/auth/react/adapters";

const NEON_AUTH_URL = ((import.meta.env["VITE_NEON_AUTH_URL"] as string | undefined) ?? "").trim();

export const hasNeonAuthUrl = Boolean(NEON_AUTH_URL);

const rawClient = createAuthClient(
  NEON_AUTH_URL || "https://neon-auth-not-configured.invalid/neondb/auth",
  {
    adapter: BetterAuthReactAdapter({
      fetchOptions: {
        credentials: "include",
      },
    }),
  },
);

// @neon/auth@0.10.0 widens `supportedBetterAuthClientPlugins` to an array in its .d.ts,
// which hides plugin methods (jwtClient().token, emailOTPClient().emailOtp) from TS even
// though both are registered at runtime. Provide narrow types for the methods we call.
type AuthErrorResult = { message?: string | undefined } | null;

type NeonPluginExtensions = {
  token: () => Promise<{ data: { token?: string } | null; error: AuthErrorResult }>;
  emailOtp: {
    requestPasswordReset: (input: { email: string }) => Promise<{ error: AuthErrorResult }>;
    resetPassword: (input: {
      email: string;
      otp: string;
      password: string;
    }) => Promise<{ error: AuthErrorResult }>;
  };
};

export const authClient = rawClient as typeof rawClient & NeonPluginExtensions;
