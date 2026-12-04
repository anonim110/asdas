import { type ReactNode, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useT } from '../lib/i18n';

const protectedPath = /^\/api\/conversations\/[a-zA-Z0-9_-]+\/attachments\/dm-[0-9a-f]{32}$/;

function PrivateAttachment({ path, children }: { path: string; children: (url: string) => ReactNode }) {
  const t = useT();
  const placeholder = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const element = placeholder.current;
    if (!element || !('IntersectionObserver' in window)) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    let blobUrl: string | undefined;
    // Use the authenticated Axios instance, including the normal token refresh.
    api.get<Blob>(path.slice('/api'.length), { responseType: 'blob', signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        blobUrl = URL.createObjectURL(data);
        setUrl(blobUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [path, visible]);

  return url ? children(url) : (
    <div ref={placeholder} className="min-w-32 px-3 py-2 text-xs" role="status">
      {failed ? t('attachmentUnavailable') : t('loading')}
    </div>
  );
}

export function MessageAttachment({ url, children }: { url: string; children: (url: string) => ReactNode }) {
  // Existing attachments keep their previous URLs. Bearer credentials are
  // only used for the exact relative API route generated for new attachments.
  return protectedPath.test(url) ? <PrivateAttachment key={url} path={url}>{children}</PrivateAttachment> : children(url);
}
