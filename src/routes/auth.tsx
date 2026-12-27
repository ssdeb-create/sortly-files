import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { authClient, hasNeonAuthUrl } from "@/lib/auth-client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FolderTree, Loader2 } from "lucide-react";

export const Route = createFileRoute("/auth")({
  component: AuthPage,
});

function AuthPage() {
  const { user, loading, refreshSession } = useAuth();
  const navigate = useNavigate();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [forgot, setForgot] = useState(false);
  const [resetStep, setResetStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!loading && user) navigate({ to: "/" });
  }, [loading, user, navigate]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!hasNeonAuthUrl) {
      toast.error("Auth is not configured (missing VITE_NEON_AUTH_URL).");
      return;
    }
    setBusy(true);
    try {
      if (mode === "signup") {
        const name = displayName.trim() || email.split("@")[0] || "User";
        const { error } = await authClient.signUp.email({
          email,
          password,
          name,
        });
        if (error) throw new Error(error.message || "Could not create account");
        await refreshSession();
        toast.success("Account created! Welcome to Sortly.");
        navigate({ to: "/" });
      } else {
        const { error } = await authClient.signIn.email({ email, password });
        if (error) throw new Error(error.message || "Invalid email or password");
        await refreshSession();
        navigate({ to: "/" });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function sendRecovery(e: React.FormEvent) {
    e.preventDefault();
    if (!hasNeonAuthUrl) {
      toast.error("Auth is not configured (missing VITE_NEON_AUTH_URL).");
      return;
    }
    setBusy(true);
    try {
      if (resetStep === "email") {
        const { error } = await authClient.emailOtp.requestPasswordReset({ email });
        if (error) throw new Error(error.message || "Could not send reset code");
        toast.success("If that email has an account, a reset code is on its way.");
        setResetStep("code");
      } else {
        const { error } = await authClient.emailOtp.resetPassword({
          email,
          otp: otp.trim(),
          password: newPassword,
        });
        if (error) throw new Error(error.message || "Could not reset password");
        toast.success("Password updated. You can sign in now.");
        setForgot(false);
        setResetStep("email");
        setOtp("");
        setNewPassword("");
        setMode("signin");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Password reset failed");
    } finally {
      setBusy(false);
    }
  }

  async function google() {
    if (!hasNeonAuthUrl) {
      toast.error("Auth is not configured (missing VITE_NEON_AUTH_URL).");
      return;
    }
    setBusy(true);
    try {
      const { error } = await authClient.signIn.social({
        provider: "google",
        callbackURL: window.location.origin,
      });
      if (error) throw new Error(error.message || "Google sign-in failed");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Google sign-in failed. Try email instead.",
      );
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="panel w-full max-w-md p-8">
        <Link to="/" className="mb-8 flex items-center gap-2 text-primary">
          <FolderTree className="h-6 w-6" />
          <span className="font-display text-lg font-semibold text-foreground">Sortly</span>
        </Link>
        <h1 className="text-2xl font-semibold">
          {forgot
            ? "Reset your password"
            : mode === "signin"
              ? "Welcome back"
              : "Create your vault"}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Files get read, understood and filed automatically.
        </p>

        {!hasNeonAuthUrl && (
          <p className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
            Missing <code>VITE_NEON_AUTH_URL</code> environment variable.
          </p>
        )}

        {forgot ? (
          <form onSubmit={sendRecovery} className="mt-6 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="recovery-email">Account email</Label>
              <Input
                id="recovery-email"
                type="email"
                required
                disabled={resetStep === "code"}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </div>
            {resetStep === "code" && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="recovery-otp">Verification code</Label>
                  <Input
                    id="recovery-otp"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    required
                    value={otp}
                    onChange={(e) => setOtp(e.target.value)}
                    placeholder="123456"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="recovery-new-password">New password</Label>
                  <Input
                    id="recovery-new-password"
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="At least 8 characters"
                  />
                </div>
              </>
            )}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {resetStep === "email" ? "Send reset code" : "Update password"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              onClick={() => {
                setForgot(false);
                setResetStep("email");
                setOtp("");
                setNewPassword("");
              }}
            >
              Back to sign in
            </Button>
          </form>
        ) : (
          <form onSubmit={submit} className="mt-6 space-y-4">
            {mode === "signup" && (
              <div className="space-y-2">
                <Label htmlFor="display-name">Display name</Label>
                <Input
                  id="display-name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your name"
                />
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
              />
            </div>
            {mode === "signin" && (
              <button
                type="button"
                className="text-sm text-primary hover:underline"
                onClick={() => setForgot(true)}
              >
                Forgot password?
              </button>
            )}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {mode === "signin" ? "Sign in" : "Sign up"}
            </Button>
          </form>
        )}

        {!forgot && (
          <>
            <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              or
              <span className="h-px flex-1 bg-border" />
            </div>

            <Button variant="secondary" className="w-full" onClick={google} disabled={busy}>
              Continue with Google
            </Button>

            <button
              type="button"
              className="mt-6 w-full text-sm text-muted-foreground hover:text-foreground"
              onClick={() => setMode(mode === "signin" ? "signup" : "signin")}
            >
              {mode === "signin"
                ? "No account yet? Create one"
                : "Already have an account? Sign in"}
            </button>
          </>
        )}
      </div>
    </main>
  );
}
