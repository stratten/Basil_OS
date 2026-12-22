const WINDOWS_DRIVE_PATH_PATTERN = /^[a-zA-Z]:[\\/]/;
const WINDOWS_UNC_PATH_PATTERN = /^\\\\[^\\]+\\[^\\]+/;

/**
 * Returns true for POSIX absolute paths (`/Users/...`), Windows drive paths (`C:\Users\...` or `C:/Users/...`), and Windows UNC paths (`\\host\share\...`).
 */
export function isAbsoluteLocalPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  return (
    value.startsWith('/') ||
    WINDOWS_DRIVE_PATH_PATTERN.test(value) ||
    WINDOWS_UNC_PATH_PATTERN.test(value)
  );
}
