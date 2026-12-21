import { app, BrowserWindow, ipcMain, dialog, shell, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import started from 'electron-squirrel-startup';
import {
  analyzeSong,
  readMetadata,
  writeMetadata,
  readAnalysisFromFile,
  writeAnalysisToFile,
  findAudioFiles,
  transformAnalysisToMetadata,
  hasBeenAnalyzed,
  checkHasBeenAnalyzedBatch,
  expandPaths,
  testApiKey,
} from './services/musicTaggerService';
import { getSettings, setSettings } from './services/settingsService';
import { handleOpenExternal } from './services/openExternalValidation';

const devServerUrl =
  typeof MAIN_WINDOW_VITE_DEV_SERVER_URL !== 'undefined'
    ? MAIN_WINDOW_VITE_DEV_SERVER_URL
    : undefined;
const rendererName =
  typeof MAIN_WINDOW_VITE_NAME !== 'undefined'
    ? MAIN_WINDOW_VITE_NAME
    : 'main_window';
const rendererIndexPath = path.join(
  __dirname,
  `../renderer/${rendererName}/index.html`,
);

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

const getDevServerUrl = (): string | undefined =>
  typeof MAIN_WINDOW_VITE_DEV_SERVER_URL !== 'undefined' && MAIN_WINDOW_VITE_DEV_SERVER_URL
    ? MAIN_WINDOW_VITE_DEV_SERVER_URL
    : undefined;

const getTrustedRendererIndexPath = (): string => {
  const rendererName =
    typeof MAIN_WINDOW_VITE_NAME !== 'undefined' && MAIN_WINDOW_VITE_NAME
      ? MAIN_WINDOW_VITE_NAME
      : 'main_window';
  return path.resolve(__dirname, `../renderer/${rendererName}/index.html`);
};

const isTrustedAppUrl = (rawUrl: string | undefined): boolean => {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return false;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return false;
  }

  const devServerUrl = getDevServerUrl();
  if (devServerUrl) {
    try {
      const trustedDevUrl = new URL(devServerUrl);
      return trustedDevUrl.origin !== 'null' && parsedUrl.origin === trustedDevUrl.origin;
    } catch {
      return false;
    }
  }

  if (parsedUrl.protocol !== 'file:') {
    return false;
  }

  try {
    const requestedPath = path.resolve(fileURLToPath(parsedUrl));
    const trustedPath = getTrustedRendererIndexPath();
    if (process.platform === 'win32') {
      return requestedPath.toLowerCase() === trustedPath.toLowerCase();
    }
    return requestedPath === trustedPath;
  } catch {
    return false;
  }
};

type SecureIpcHandler<TArgs extends unknown[], TResult> = (
  event: IpcMainInvokeEvent,
  ...args: TArgs
) => TResult | Promise<TResult>;

const registerSecureIpcHandler = <TArgs extends unknown[], TResult>(
  channel: string,
  handler: SecureIpcHandler<TArgs, TResult>
): void => {
  ipcMain.handle(channel, async (event, ...args) => {
    const senderUrl = event?.senderFrame?.url;
    if (!isTrustedAppUrl(senderUrl)) {
      throw new Error(`Unauthorized IPC call on channel "${channel}" from untrusted origin`);
    }
    return handler(event, ...(args as TArgs));
  });
};

// IPC Handlers
registerSecureIpcHandler('analyze-file', async (_, filePath: string, prompt?: string) => {
  return analyzeSong(filePath, prompt);
});

registerSecureIpcHandler('test-api-key', async (_, apiKey: string) => {
  return testApiKey(apiKey);
});

registerSecureIpcHandler('open-external', async (event, url: unknown) => {
  return handleOpenExternal(
    event,
    url,
    { devServerUrl, rendererIndexPath },
    (validatedUrl) => shell.openExternal(validatedUrl),
  );
});

registerSecureIpcHandler('read-tags', async (_, filePath: string) => {
  return readMetadata(filePath);
});

registerSecureIpcHandler('has-been-analyzed', async (_, filePath: string) => {
  return hasBeenAnalyzed(filePath);
});

registerSecureIpcHandler('has-been-analyzed-batch', async (_, filePaths: string[]) => {
  return checkHasBeenAnalyzedBatch(filePaths);
});

registerSecureIpcHandler(
  'write-tags',
  async (_, filePath: string, metadata: unknown, mergeStrategy?: string) => {
    return writeMetadata(filePath, metadata, (mergeStrategy as any) ?? 'keep-existing');
  }
);

registerSecureIpcHandler(
  'write-tags-from-analysis',
  async (
    _,
    filePath: string,
    analysis: unknown,
    mergeStrategy?: string,
    commentStrategy?: string
  ) => {
    const metadata = transformAnalysisToMetadata(analysis as any, (commentStrategy as any) ?? 'tags+summary');
    return writeMetadata(filePath, metadata, (mergeStrategy as any) ?? 'keep-existing');
  }
);

registerSecureIpcHandler('read-analysis-from-file', async (_, filePath: string) => {
  return readAnalysisFromFile(filePath);
});

registerSecureIpcHandler('write-analysis-to-file', async (_, filePath: string, analysis: unknown) => {
  return writeAnalysisToFile(filePath, analysis as any);
});

registerSecureIpcHandler('select-files', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'Audio Files',
        extensions: ['mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aiff', 'aif', 'm4p', 'mp4', '3gp'],
      },
    ],
  });
  return result.canceled ? [] : result.filePaths;
});

registerSecureIpcHandler('select-directory', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return [];
  }
  return await findAudioFiles(result.filePaths[0]);
});

<<<<<<< HEAD
registerSecureIpcHandler('expand-paths', async (_, paths: string[]) => {
  return expandPaths(paths);
=======
ipcMain.handle('expand-paths', async (_, paths: string[]) => {
  return await expandPaths(paths);
>>>>>>> origin/stitch/async-fs-io-bounded-batch-ipc-jm1-1e5a7e98-0a92-4fe7-aeb9-84128bd68a0d
});

registerSecureIpcHandler('get-settings', () => {
  return getSettings();
});

registerSecureIpcHandler('set-settings', (_, settings: unknown) => {
  return setSettings(settings as any);
});

const createWindow = () => {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 800,
    height: 600,
    minWidth: 500,
    minHeight: 500,
    icon: app.isPackaged
      ? path.join(process.resourcesPath, 'assets/icon.png')
      : path.join(__dirname, '../../assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if (!isTrustedAppUrl(navigationUrl)) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('will-redirect', (event, redirectUrl) => {
    if (!isTrustedAppUrl(redirectUrl)) {
      event.preventDefault();
    }
  });

  // and load the index.html of the app.
  const devServerUrl = getDevServerUrl();
  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl);
  } else {
    mainWindow.loadFile(getTrustedRendererIndexPath());
  }

  // Open DevTools only in development
  if (!app.isPackaged) {
    mainWindow.webContents.openDevTools();
  }
};

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.on('ready', createWindow);

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and import them here.
