import { useEffect, useState, type ReactNode } from 'react';
import { UserRound, LogOut } from 'lucide-react';
import { bootstrapRemote, isServerMode, loginRemote, logoutRemote, refreshRemote, startRemotePolling, useRemoteStatus, retryPendingRemote } from '../data/remote';
import { Button, Field, Input, Notice } from '../ui';
import './auth.css';

export function AuthGate({ children }: { children: ReactNode }) {
  const status = useRemoteStatus();
  const [login, setLogin] = useState('владелец');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!isServerMode) return;
    bootstrapRemote().catch(() => {});
    const stop = startRemotePolling();
    return () => {stop();};
  }, []);
  if (!isServerMode) return <>{children}</>;
  if (status.hasSnapshot && status.state !== 'unauthenticated' && status.state !== 'loading') return <>{children}</>;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); if(busy) return;
    setBusy(true); setError('');
    try {await loginRemote(login.trim(), password);setPassword('');}
    catch {setError('Не удалось войти. Проверьте логин, пароль и связь с сервером.');}
    finally {setBusy(false);}
  };
  return <main className="auth-page"><form className="auth-form" onSubmit={submit}>
    <img src={`${import.meta.env.BASE_URL}brand/bytmarket-color.png`} alt="БытМаркет" className="auth-logo" />
    <div className="auth-owner"><UserRound size={24} /><span>Владелец</span></div>
    <h1>Вход в CRM</h1><p>Товары, заказы и деньги в одном месте.</p>
    {error ? <Notice tone="bad">{error}</Notice> : null}
    {status.state==='disconnected' ? <Notice tone="warn">Нет связи с сервером. Данные не изменены.</Notice> : null}
    <Field label="Логин"><Input aria-label="Логин" autoComplete="username" value={login} onChange={e=>setLogin(e.target.value)} required /></Field>
    <Field label="Пароль"><Input aria-label="Пароль" type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required /></Field>
    <Button variant="primary" type="submit" disabled={busy || status.state==='loading'}>{busy?'Входим…':status.state==='loading'?'Подключаемся…':'Войти'}</Button>
  </form></main>;
}

export function ConnectionStatus() {
  const s=useRemoteStatus();
  if(!isServerMode)return null;
  const label=s.state==='saving'?'Сохраняем…':s.state==='disconnected'?'Нет связи':s.state==='saved'?'Сохранено':s.state==='unauthenticated'?'Нужен вход':'Подключаемся…';
  return <div className="auth-connection" role="status"><span>{label}</span>{s.state==='disconnected'?<Button size="sm" onClick={async()=>{try{if(s.hasPending)await retryPendingRemote();else await refreshRemote();}catch{/* status carries failure */}}}>{s.hasPending?'Проверить сохранение':'Повторить'}</Button>:null}<button className="btn btn-ghost btn-icon" title="Выйти" aria-label="Выйти" onClick={async()=>{try{await logoutRemote();}catch{/* status carries failure */}}}><LogOut size={18}/></button></div>;
}
