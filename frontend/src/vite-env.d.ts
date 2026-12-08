/// <reference types="vite/client" />

/**
 * Typed environment variables. Without this, `import.meta.env.VITE_*` is `any`,
 * which the no-any rule rightly rejects and which would let a typo through
 * silently.
 *
 * There is only one variable now: the dashboard is Hadoop-only and reaches
 * everything through the backend. No MongoDB URI, HDFS address or Spark
 * configuration is ever exposed to the browser.
 */
interface ImportMetaEnv {
  /** Base URL of the analytics/ingestion backend. */
  readonly VITE_BACKEND_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
