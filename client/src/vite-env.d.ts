/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL: string;
  readonly VITE_TURN_URL?: string;
  readonly VITE_TURN_USERNAME?: string;
  readonly VITE_TURN_CREDENTIAL?: string;
  readonly VITE_PUSH_ANDROID?: string;
  readonly VITE_PUSH_IOS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

