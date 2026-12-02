import { useEffect, useState, type FormEvent } from 'react';
import { PageHeader } from '../../shell/PageHeader';
import { Button, Card, Field, Input, Notice } from '../../ui';
import { getAccountLogin, isServerMode, updateAccount } from '../../data/remote';

export function AccountPage() {
  const [login, setLogin] = useState('');
  const [original, setOriginal] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [visible, setVisible] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  useEffect(() => {
    let active = true;
    if (isServerMode) void getAccountLogin().then(value => {
      if (active) { setLogin(value); setOriginal(value); setReady(!!value); }
    }).catch(() => { if (active) setError('Не удалось загрузить логин. Обновите страницу.'); });
    return () => { active = false; };
  }, []);
  const save = async (event: FormEvent) => {
    event.preventDefault(); setSuccess(false); setError('');
    if (newPassword !== repeat) { setError('Новые пароли не совпадают'); return; }
    setBusy(true);
    try {
      await updateAccount({ login: login.trim(), currentPassword, newPassword });
      setOriginal(login.trim()); setLogin(login.trim()); setCurrentPassword(''); setNewPassword(''); setRepeat(''); setVisible(false); setSuccess(true);
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось сохранить. Проверьте соединение.'); }
    finally { setBusy(false); }
  };
  return <div className="set-page">
    <PageHeader section="settings" />
    <div style={{ maxWidth: 600, width: '100%' }}>
      <Card title="Вход владельца" sub="Эти данные используются на телефоне, планшете и компьютере">
        {!isServerMode ? <Notice>Смена данных входа доступна в рабочей CRM на сервере.</Notice> :
          <form onSubmit={save} className="col-4" style={{ gap: 20 }}>
            <Field label="Логин" hint="От 3 до 64 букв или цифр. Можно использовать точку, дефис и подчёркивание.">
              <Input name="username" autoComplete="username" required minLength={3} maxLength={64} value={login} disabled={!ready || busy} onChange={e => setLogin(e.target.value)} />
            </Field>
            <Field label="Текущий пароль" hint="Нужен, чтобы подтвердить изменение">
              <Input name="current-password" autoComplete="current-password" type={visible ? 'text' : 'password'} required maxLength={1024} value={currentPassword} disabled={busy} onChange={e => setCurrentPassword(e.target.value)} />
            </Field>
            <Field label="Новый пароль" hint="Можно оставить пустым, чтобы изменить только логин. Для нового пароля - минимум 16 символов, буквы и цифры; удобно использовать несколько слов.">
              <Input name="new-password" autoComplete="new-password" type={visible ? 'text' : 'password'} minLength={16} maxLength={128} value={newPassword} disabled={busy} onChange={e => setNewPassword(e.target.value)} />
            </Field>
            <Field label="Повторите новый пароль">
              <Input name="repeat-password" autoComplete="new-password" type={visible ? 'text' : 'password'} required={!!newPassword} maxLength={128} value={repeat} disabled={busy} onChange={e => setRepeat(e.target.value)} />
            </Field>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={visible} onChange={e => setVisible(e.target.checked)} />Показать пароли</label>
            <p className="muted" style={{ margin: 0 }}>После сохранения на остальных устройствах потребуется войти заново. Здесь вы останетесь в CRM.</p>
            {error && <div role="alert"><Notice tone="warn">{error}</Notice></div>}
            {success && <div role="status"><Notice>Данные входа сохранены. Используйте новый логин и пароль при следующем входе.</Notice></div>}
            <Button variant="primary" type="submit" loading={busy} disabled={!ready || !currentPassword || (login.trim() === original && !newPassword)}>Сохранить данные входа</Button>
          </form>}
      </Card>
    </div>
  </div>;
}
