import React from 'react';
import ReactDOM from 'react-dom/client';
import { SettingsModal } from '@/components/settings/SettingsModal';

function OptionsPage() {
  return (
    <div style={{ width: '100%', maxWidth: 700, padding: 20 }}>
      <SettingsModal isOpen={true} onClose={() => window.close()} />
    </div>
  );
}

const root = document.getElementById('root');
if (root) {
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <OptionsPage />
    </React.StrictMode>,
  );
}

