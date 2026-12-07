import { Link } from 'react-router-dom';
import { useT } from '../lib/i18n';

export function NotFound() {
  const t = useT();
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 p-8 text-center">
      <h1 className="text-3xl font-extrabold">{t('nfTitle')}</h1>
      <p className="text-gray-500">{t('nfText')}</p>
      <Link to="/home" className="btn-primary">
        Back home
      </Link>
    </div>
  );
}
