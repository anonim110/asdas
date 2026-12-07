import { isNativeShell } from './platform';

type Kind = 'light' | 'medium' | 'success';

let hapticsMod: Promise<typeof import('@capacitor/haptics')> | null = null;

/** Short tactile feedback: Taptic Engine in the native app, vibration on Android web. */
export function haptic(kind: Kind = 'light') {
  try {
    if (isNativeShell()) {
      hapticsMod ??= import('@capacitor/haptics');
      void hapticsMod
        .then(({ Haptics, ImpactStyle, NotificationType }) =>
          kind === 'success'
            ? Haptics.notification({ type: NotificationType.Success })
            : Haptics.impact({ style: kind === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light }),
        )
        .catch(() => undefined);
      return;
    }
    navigator.vibrate?.(kind === 'medium' ? 18 : kind === 'success' ? [10, 40, 10] : 8);
  } catch {
    /* not supported */
  }
}
