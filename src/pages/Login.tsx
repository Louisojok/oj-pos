import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, BarChart3, CloudOff, Eye, EyeOff, LockKeyhole, ShieldCheck, ShoppingBasket, WifiOff } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { Button, Input } from '../components/ui';

const highlights = [
  { icon: ShoppingBasket, title: 'Fast selling, even offline', text: 'Sales, receipts, stock and customer debts keep working when the internet drops.' },
  { icon: ShieldCheck, title: 'Owner-controlled credit', text: 'Every credit sale waits for the owner. Limits, repayments and debt ageing stay in one place.' },
  { icon: BarChart3, title: 'Know your real profit', text: 'Sales, cost of goods, expenses and cash position from actual shop records.' }
];

export default function LoginPage() {
  const { login, user, online } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (user) navigate('/', { replace: true });
  }, [user, navigate]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    setBusy(true);
    try {
      await login(email.trim(), password);
      const from = (location.state as any)?.from;
      navigate(from && from !== '/login' ? from : '/', { replace: true });
    } catch (err: any) {
      setError(err?.message || 'Could not sign in. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen bg-ink-50">
      {/* Brand panel */}
      <div className="relative hidden w-[46%] flex-col justify-between overflow-hidden bg-ink-900 px-10 py-12 text-white lg:flex xl:px-16">
        <div className="pointer-events-none absolute -right-40 -top-40 h-[420px] w-[420px] rounded-full bg-brand-500/25 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-52 -left-24 h-[420px] w-[420px] rounded-full bg-mint-500/15 blur-3xl" />
        <div className="relative">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-400 to-brand-600 text-base font-black shadow-lg shadow-brand-900/40">OJ</div>
            <div>
              <p className="text-[15px] font-extrabold leading-tight">OJ ELECTRONIC</p>
              <p className="text-xs font-medium text-ink-300">AND PHONE ACCESSORIES</p>
            </div>
          </div>
          <div className="mt-16 max-w-lg">
            <p className="text-xs font-bold uppercase tracking-[0.22em] text-brand-300">Alero Town Board · Nwoya District</p>
            <h1 className="mt-4 text-4xl font-extrabold leading-[1.12] tracking-tight xl:text-5xl">
              One shop.
              <br />
              Every sale, every shilling,
              <span className="text-brand-400"> accounted for.</span>
            </h1>
            <p className="mt-5 max-w-md text-[15px] leading-relaxed text-ink-300">
              The point of sale and business manager built for OJ Electronics. It keeps selling when the network is down, then syncs itself when the internet returns.
            </p>
          </div>
        </div>
        <div className="relative space-y-4">
          {highlights.map(({ icon: Icon, title, text }) => (
            <div key={title} className="flex gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-brand-300">
                <Icon className="h-[18px] w-[18px]" />
              </div>
              <div>
                <p className="text-sm font-bold">{title}</p>
                <p className="text-xs leading-relaxed text-ink-300">{text}</p>
              </div>
            </div>
          ))}
          <p className="pt-4 text-[11px] text-ink-400">Prices in Uganda Shillings (UGX) · Made for Windows and Android</p>
        </div>
      </div>

      {/* Login form */}
      <div className="flex flex-1 items-center justify-center px-5 py-10 sm:px-10">
        <div className="w-full max-w-md">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-400 to-brand-600 text-sm font-black text-white">OJ</div>
            <div>
              <p className="text-sm font-extrabold leading-tight text-ink-900">OJ ELECTRONIC</p>
              <p className="text-[11px] font-medium text-ink-500">AND PHONE ACCESSORIES</p>
            </div>
          </div>

          <div className="card p-6 sm:p-8">
            <h2 className="text-2xl font-extrabold tracking-tight text-ink-900">Welcome back</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-500">Sign in with the employee account given to you by the owner.</p>

            {!online ? (
              <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-900">
                <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
                <p>You are offline. Signing in needs a connection once. After that, this device can keep selling offline.</p>
              </div>
            ) : null}
            {error ? (
              <div className="mt-5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-sm font-medium text-red-800" role="alert">
                {error}
              </div>
            ) : null}

            <form onSubmit={(e) => void submit(e)} className="mt-6 space-y-4">
              <Input
                label="Email address"
                name="email"
                type="email"
                inputMode="email"
                autoComplete="username"
                placeholder="name@ojelectronics.ug"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoFocus
              />
              <div>
                <label htmlFor="password" className="label">
                  Password
                </label>
                <div className="relative">
                  <LockKeyhole className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
                  <input
                    id="password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="Your password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="input pl-10 pr-11"
                    required
                  />
                  <button type="button" onClick={() => setShowPassword((v) => !v)} className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700" aria-label={showPassword ? 'Hide password' : 'Show password'}>
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <Button type="submit" size="lg" loading={busy} disabled={!online} className="w-full" icon={!busy ? <ArrowRight className="h-4 w-4" /> : undefined}>
                {online ? 'Sign in to the shop' : 'Connect to sign in'}
              </Button>
            </form>

            {!online ? (
              <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-ink-500">
                <CloudOff className="h-3.5 w-3.5" /> Already signed in on this device? Reopen the installed app, not this page.
              </p>
            ) : null}
          </div>

          <p className="mt-6 text-center text-xs leading-relaxed text-ink-500">
            Forgot your password? Ask the owner to reset it in <span className="font-semibold text-ink-700">Employees &amp; Roles</span>.
            <br />
            First-time setup details are in the installation guide.
          </p>
        </div>
      </div>
    </div>
  );
}
