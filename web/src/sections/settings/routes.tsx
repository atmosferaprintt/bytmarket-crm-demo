import { isServerMode } from '../../data/remote';
import { Navigate, Route, Routes } from 'react-router-dom';
import './settings.css';
import { AccountPage } from './AccountPage';
import { CompanyPage } from './CompanyPage';
import { TeamPage } from './team/TeamPage';
import { SetupPage } from './setup/SetupPage';
import { IntegrationsPage } from './IntegrationsPage';

/** Раздел «Настройки» (только владелец): компания, команда и права, подготовка к работе, подключения. */
export default function Section() {
  return (
    <Routes>
      <Route index element={<CompanyPage />} />
      <Route path="account" element={<AccountPage />} />
      <Route path="team" element={isServerMode ? <Navigate to="/settings" replace /> : <TeamPage />} />
      <Route path="setup" element={<SetupPage />} />
      <Route path="integrations" element={<IntegrationsPage />} />
      <Route path="*" element={<Navigate to="/settings" replace />} />
    </Routes>
  );
}
