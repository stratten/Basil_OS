import { describe, expect, it } from 'vitest';
import { planBackendLaunch, type BackendLaunchInput } from './backendLaunchPlan';

function input(overrides: Partial<BackendLaunchInput> = {}): BackendLaunchInput {
  return {
    packaged: true,
    platform: 'darwin',
    resourcesPath: '/Applications/Basil.app/Contents/Resources',
    sourceBackendRoot: '/repo/backend/src',
    appSupportDir: '/Users/me/Library/Application Support/com.stratten.basil',
    portFile: '/Users/me/Library/Application Support/com.stratten.basil/server_port',
    port: 8123,
    env: { HOME: '/Users/me', PATH: '/opt/homebrew/bin:/usr/bin' },
    ...overrides,
  };
}

describe('planBackendLaunch', () => {
  it('keeps the development launch unchanged when unpackaged', () => {
    const env = { BASIL_PYTHON_EXECUTABLE: '/venv/bin/python', KEEP: 'yes' };
    const plan = planBackendLaunch(input({ packaged: false, env }));
    expect(plan).toEqual({ pythonExecutable: '/venv/bin/python', backendEntryArgs: ['-m', 'api.main'], workingDirectory: '/repo/backend/src', environment: env });
    expect(planBackendLaunch(input({ packaged: false, env: {} })).pythonExecutable).toBe('python3');
  });

  it('runs the bundled interpreter with the bundle layout on macOS', () => {
    const plan = planBackendLaunch(input());
    const backend = '/Applications/Basil.app/Contents/Resources/backend';
    const site = `${backend}/python/lib/python3.11/site-packages`;
    expect(plan.pythonExecutable).toBe(`${backend}/python/bin/python3`);
    expect(plan.workingDirectory).toBe(backend);
    expect(plan.backendEntryArgs).toEqual(['-m', 'api.main', '--host', '127.0.0.1', '--port', '8123', '--port-file', '/Users/me/Library/Application Support/com.stratten.basil/server_port', '--log-level', 'info']);
    expect(plan.environment.PYTHONPATH).toBe(`${backend}/src:${site}`);
    expect(plan.environment.DYLD_LIBRARY_PATH).toBe([`${site}/_soundfile_data`, `${backend}/dependencies/libs`, `${site}/torch/lib`, `${site}/numpy/.dylibs`].join(':'));
    expect(plan.environment.SOUNDFILE_LIBRARY).toBe(`${backend}/dependencies/libs/libsndfile.dylib`);
    expect(plan.environment.PATH).toBe(`${backend}/python/bin:${backend}/bin:/usr/bin:/bin:/usr/sbin:/sbin`);
    expect(plan.environment.APP_SUPPORT_DIR).toBe('/Users/me/Library/Application Support/com.stratten.basil');
  });

  it('sets the same switches as the Swift launcher', () => {
    const { environment } = planBackendLaunch(input());
    expect(environment).toMatchObject({
      BASIL_BUNDLED: 'true',
      BASIL_CREDENTIAL_HOST: 'client',
      BASIL_ROTATE_BACKEND_CREDENTIALS: '1',
      PYTHONNOUSERSITE: '1',
      PYTHONOPTIMIZE: '',
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      PYTHONFAULTHANDLER: '1',
      OMP_NUM_THREADS: '1',
      MKL_NUM_THREADS: '1',
      OPENBLAS_NUM_THREADS: '1',
      PYTORCH_MPS_HIGH_WATERMARK_RATIO: '0.0',
      CUDA_VISIBLE_DEVICES: '',
    });
    expect(environment.HOME).toBe('/Users/me');
  });

  it('keeps an inherited loader path after the bundle libraries and drops variables that would leave the bundle', () => {
    const { environment } = planBackendLaunch(input({ env: { DYLD_LIBRARY_PATH: '/custom/lib', ELECTRON_RUN_AS_NODE: '1', PYTHONHOME: '/elsewhere', PYTHONSTARTUP: '/x.py', PYTHONUSERBASE: '/u' } }));
    expect(environment.DYLD_LIBRARY_PATH?.endsWith(':/custom/lib')).toBe(true);
    for (const key of ['ELECTRON_RUN_AS_NODE', 'PYTHONHOME', 'PYTHONSTARTUP', 'PYTHONUSERBASE']) expect(environment[key]).toBeUndefined();
  });

  it('does not change the environment it was given', () => {
    const env = { PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1' };
    planBackendLaunch(input({ env }));
    expect(env).toEqual({ PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1' });
  });

  it('uses LD_LIBRARY_PATH and no macOS-only variables on Linux', () => {
    const plan = planBackendLaunch(input({ platform: 'linux', resourcesPath: '/opt/Basil/resources' }));
    const backend = '/opt/Basil/resources/backend';
    expect(plan.pythonExecutable).toBe(`${backend}/python/bin/python3`);
    expect(plan.environment.LD_LIBRARY_PATH).toBe([`${backend}/python/lib/python3.11/site-packages/_soundfile_data`, `${backend}/dependencies/libs`, `${backend}/python/lib/python3.11/site-packages/torch/lib`].join(':'));
    expect(plan.environment.DYLD_LIBRARY_PATH).toBeUndefined();
    expect(plan.environment.SOUNDFILE_LIBRARY).toBeUndefined();
  });

  it('uses the Windows layout, drive-letter paths, and a single PATH key on Windows', () => {
    const plan = planBackendLaunch(input({ platform: 'win32', resourcesPath: 'C:\\Program Files\\Basil\\resources', env: { Path: 'C:\\Windows\\System32' } }));
    const backend = 'C:\\Program Files\\Basil\\resources\\backend';
    expect(plan.pythonExecutable).toBe(`${backend}\\python\\python.exe`);
    expect(plan.environment.PYTHONPATH).toBe(`${backend}\\src;${backend}\\python\\Lib\\site-packages`);
    expect(plan.environment.PATH).toBe([`${backend}\\python`, `${backend}\\bin`, `${backend}\\dependencies\\libs`, `${backend}\\python\\Lib\\site-packages\\torch\\lib`, 'C:\\Windows\\System32'].join(';'));
    expect(plan.environment.Path).toBeUndefined();
    expect(plan.environment.DYLD_LIBRARY_PATH).toBeUndefined();
    expect(plan.environment.LD_LIBRARY_PATH).toBeUndefined();
  });
});
