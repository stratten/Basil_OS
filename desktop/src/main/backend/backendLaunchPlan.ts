import path from 'node:path';

/** The Python minor version the bundled interpreter is built from, which names its `site-packages` folder on macOS and Linux. */
export const BUNDLED_PYTHON_MINOR = '3.11';

export interface BackendLaunchInput {
  /** Whether the host runs from an installed application bundle rather than a repository checkout. */
  packaged: boolean;
  platform: NodeJS.Platform;
  /** The folder that holds the bundled `backend` directory: `process.resourcesPath` when packaged. */
  resourcesPath: string;
  /** The repository's `backend/src`, which an unpackaged host runs the backend from. */
  sourceBackendRoot: string;
  /** The writable folder the backend keeps its state in. */
  appSupportDir: string;
  /** The file the backend writes its listening port to, which the host reads back. */
  portFile: string;
  /** The loopback port the host picked for the backend. */
  port: number;
  /** The host's own environment, which the backend inherits except for what the plan overrides. */
  env: NodeJS.ProcessEnv;
}

export interface BackendLaunch {
  pythonExecutable: string;
  backendEntryArgs: string[];
  workingDirectory: string;
  environment: NodeJS.ProcessEnv;
}

/** Environment the host must not hand to the bundled interpreter, because it would redirect it away from the bundle. */
const INHERITED_KEYS_TO_DROP = ['ELECTRON_RUN_AS_NODE', 'PYTHONHOME', 'PYTHONSTARTUP', 'PYTHONUSERBASE'];

/**
 * What it takes to start the backend, as data.
 *
 * Unpackaged, this is the long-standing development launch: the interpreter from `BASIL_PYTHON_EXECUTABLE` (or `python3`) running `-m api.main` in the checkout, with the host's environment untouched.
 *
 * Packaged, it is the bundle's relocatable interpreter with the environment the Swift app's `start_backend.sh` builds for the same `backend` folder, so both hosts run an identical backend: the bundled source and site-packages on `PYTHONPATH`, the bundled shared libraries ahead of any other on the loader path, the app's Keychain vault as the credential host, and fresh loopback credentials on every launch. Only the macOS layout has been exercised against a real bundle; the Linux and Windows layouts follow how their relocatable interpreters are laid out.
 */
export function planBackendLaunch(input: BackendLaunchInput): BackendLaunch {
  if (!input.packaged) {
    return {
      pythonExecutable: input.env.BASIL_PYTHON_EXECUTABLE || 'python3',
      backendEntryArgs: ['-m', 'api.main'],
      workingDirectory: input.sourceBackendRoot,
      environment: input.env,
    };
  }

  const isWindows = input.platform === 'win32';
  const p = isWindows ? path.win32 : path.posix;
  const delimiter = isWindows ? ';' : ':';
  const backendRoot = p.join(input.resourcesPath, 'backend');
  const pythonHome = p.join(backendRoot, 'python');
  const sitePackages = isWindows ? p.join(pythonHome, 'Lib', 'site-packages') : p.join(pythonHome, 'lib', `python${BUNDLED_PYTHON_MINOR}`, 'site-packages');
  const libs = p.join(backendRoot, 'dependencies', 'libs');
  const interpreterDirs = isWindows ? [pythonHome] : [p.join(pythonHome, 'bin')];
  const toolDirs = [...interpreterDirs, p.join(backendRoot, 'bin')];

  const environment: NodeJS.ProcessEnv = { ...input.env };
  for (const key of INHERITED_KEYS_TO_DROP) delete environment[key];

  environment.APP_SUPPORT_DIR = input.appSupportDir;
  environment.PYTHONPATH = [p.join(backendRoot, 'src'), sitePackages].join(delimiter);
  environment.PYTHONNOUSERSITE = '1';
  environment.PYTHONOPTIMIZE = '';
  // Python on Windows writes to the console code page (cp1252) unless told otherwise, and the backend's log lines and prints contain emoji and other non-Latin text that would raise UnicodeEncodeError there.
  environment.PYTHONUTF8 = '1';
  environment.PYTHONIOENCODING = 'utf-8';
  // A native crash prints each Python thread's stack into the backend log, which is the only trace a Windows crash leaves, because Windows keeps no crash report for it.
  environment.PYTHONFAULTHANDLER = '1';
  environment.OMP_NUM_THREADS = '1';
  environment.MKL_NUM_THREADS = '1';
  environment.OPENBLAS_NUM_THREADS = '1';
  environment.PYTORCH_MPS_HIGH_WATERMARK_RATIO = '0.0';
  environment.CUDA_VISIBLE_DEVICES = '';
  environment.BASIL_BUNDLED = 'true';
  environment.BASIL_CREDENTIAL_HOST = 'client';
  environment.BASIL_ROTATE_BACKEND_CREDENTIALS = '1';

  const soundfileData = p.join(sitePackages, '_soundfile_data');
  const torchLibs = p.join(sitePackages, 'torch', 'lib');
  if (input.platform === 'darwin') {
    // The bundle's own libraries must win over anything the user has installed, and macOS finds them through these two variables.
    environment.DYLD_LIBRARY_PATH = [soundfileData, libs, torchLibs, p.join(sitePackages, 'numpy', '.dylibs'), input.env.DYLD_LIBRARY_PATH ?? ''].filter(Boolean).join(delimiter);
    environment.SOUNDFILE_LIBRARY = p.join(libs, 'libsndfile.dylib');
    environment.PATH = [...toolDirs, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter);
  } else if (input.platform === 'linux') {
    environment.LD_LIBRARY_PATH = [soundfileData, libs, torchLibs, input.env.LD_LIBRARY_PATH ?? ''].filter(Boolean).join(delimiter);
    environment.PATH = [...toolDirs, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter);
  } else {
    // Windows resolves DLLs through PATH, and the system folders must stay on it.
    environment.PATH = [...toolDirs, libs, torchLibs, input.env.PATH ?? input.env.Path ?? ''].filter(Boolean).join(delimiter);
    // A copy of the environment is a plain object, where `Path` and `PATH` are two keys, and a child process must not get both.
    delete environment.Path;
  }

  return {
    pythonExecutable: isWindows ? p.join(pythonHome, 'python.exe') : p.join(pythonHome, 'bin', 'python3'),
    backendEntryArgs: ['-m', 'api.main', '--host', '127.0.0.1', '--port', String(input.port), '--port-file', input.portFile, '--log-level', 'info'],
    workingDirectory: backendRoot,
    environment,
  };
}
