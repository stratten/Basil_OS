import { LINUX_SANDBOX_SETUP_FLAG } from './linuxSandboxSetup/appImageSandboxProfile';

// The AppImage launcher starts Basil with this flag when Ubuntu's AppArmor restriction would stop the sandbox, to add the missing profile. That run must not start Basil's windows, backend, or single-instance lock, so it never loads the main module.
if (process.argv.includes(LINUX_SANDBOX_SETUP_FLAG)) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('./linuxSandboxSetup/runLinuxSandboxSetup').runLinuxSandboxSetup();
} else {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('./index');
}
