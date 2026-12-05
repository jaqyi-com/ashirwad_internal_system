import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { useThemeStore } from '../store/themeStore';
import { Eye, EyeOff, Lock, Mail, ArrowRight, Package, FileSpreadsheet, BarChart3, ShieldCheck, Sun, Moon, AlertCircle } from 'lucide-react';
import './Login.css';

const FEATURES = [
  { icon: Package, title: 'Live inventory', text: 'Real-time stock levels, low-stock alerts and a full movement ledger.' },
  { icon: FileSpreadsheet, title: 'Challans & purchasing', text: 'Create challans, raise POs and receive goods — stock updates itself.' },
  { icon: BarChart3, title: 'Business insights', text: 'Sales, purchases and inventory valuation at a glance.' },
];

export default function Login() {
  const [form, setForm] = useState({ email: '', password: '' });
  const [showPwd, setShowPwd] = useState(false);
  const { login, isLoading, error } = useAuthStore();
  const { theme, toggleTheme } = useThemeStore();
  const navigate = useNavigate();

  const handleSubmit = async (e) => {
    e.preventDefault();
    const ok = await login(form.email.trim(), form.password);
    if (ok) navigate('/');
  };

  return (
    <div className="login">
      {/* Brand panel */}
      <section className="login-brand" aria-hidden="true">
        <div className="login-brand-grid" />
        <div className="login-brand-glow" />
        <div className="login-brand-inner">
          <div className="login-logo-row">
            <div className="sb-logo" style={{ width: 40, height: 40, fontSize: 17, borderRadius: 11 }}>A</div>
            <div>
              <div className="login-logo-name">Ashirwad Enterprises</div>
              <div className="login-logo-sub">Inventory Management System</div>
            </div>
          </div>

          <div className="login-hero">
            <h1>Every part, every order,<br />always in sync.</h1>
            <p>One workspace for your products, stock, challans, purchases and team.</p>
          </div>

          <div className="login-features">
            {FEATURES.map(({ icon: Icon, title, text }) => (
              <div key={title} className="login-feature">
                <div className="login-feature-icon"><Icon size={18} /></div>
                <div>
                  <div className="login-feature-title">{title}</div>
                  <div className="login-feature-text">{text}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="login-brand-foot">
            <ShieldCheck size={14} /> Secure access for Ashirwad team members only
          </div>
        </div>
      </section>

      {/* Form panel */}
      <section className="login-form-panel">
        <button className="icon-btn login-theme" onClick={toggleTheme} aria-label="Toggle theme">
          {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>

        <div className="login-form-wrap">
          <div className="login-mobile-logo">
            <div className="sb-logo" style={{ width: 44, height: 44, fontSize: 18, borderRadius: 12 }}>A</div>
          </div>

          <h2 className="login-title">Welcome back</h2>
          <p className="login-sub">Sign in to your Ashirwad IMS account</p>

          {error && (
            <div className="alert alert-error" role="alert" style={{ marginBottom: 18 }}>
              <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="login-form">
            <div className="form-group">
              <label className="form-label" htmlFor="email">Email</label>
              <div className="login-input">
                <Mail size={16} />
                <input
                  id="email"
                  type="email"
                  className="form-input"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  placeholder="you@ashirwad.com"
                  autoComplete="username"
                  autoFocus
                  required
                />
              </div>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="password">Password</label>
              <div className="login-input">
                <Lock size={16} />
                <input
                  id="password"
                  type={showPwd ? 'text' : 'password'}
                  className="form-input"
                  style={{ paddingRight: 42 }}
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  required
                />
                <button type="button" className="login-eye" onClick={() => setShowPwd(!showPwd)} aria-label={showPwd ? 'Hide password' : 'Show password'}>
                  {showPwd ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={isLoading} style={{ marginTop: 6 }}>
              {isLoading ? (<><span className="spinner" style={{ width: 16, height: 16, borderWidth: 2, borderColor: 'rgba(255,255,255,0.35)', borderTopColor: '#fff' }} /> Signing in…</>)
                : (<>Sign in <ArrowRight size={16} /></>)}
            </button>
          </form>

          <p className="login-help">Forgot your password? Ask your administrator to reset it.</p>
        </div>

        <div className="login-copy">© {new Date().getFullYear()} Ashirwad Enterprises</div>
      </section>
    </div>
  );
}
