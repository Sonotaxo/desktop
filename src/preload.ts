import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('api', {
  analyzeFile: (filePath: string, prompt?: string) =>
    ipcRenderer.invoke('analyze-file', filePath, prompt),
  testApiKey: (apiKey: string) =>
    ipcRenderer.invoke('test-api-key', apiKey),
  readTags: (filePath: string) => ipcRenderer.invoke('read-tags', filePath),
  writeTags: (
    filePath: string,
    metadata: unknown,
    mergeStrategy?: string
  ) =>
    ipcRenderer.invoke('write-tags', filePath, metadata, mergeStrategy),
  writeTagsFromAnalysis: (
    filePath: string,
    analysis: unknown,
    mergeStrategy?: string,
    commentStrategy?: string
  ) =>
    ipcRenderer.invoke('write-tags-from-analysis', filePath, analysis, mergeStrategy, commentStrategy),
  readAnalysisFromFile: (filePath: string) =>
    ipcRenderer.invoke('read-analysis-from-file', filePath),
  hasBeenAnalyzed: (filePath: string) =>
    ipcRenderer.invoke('has-been-analyzed', filePath),
  hasBeenAnalyzedBatch: (filePaths: string[]) =>
    ipcRenderer.invoke('has-been-analyzed-batch', filePaths),
  writeAnalysisToFile: (filePath: string, analysis: unknown) =>
    ipcRenderer.invoke('write-analysis-to-file', filePath, analysis),
  selectFiles: () => ipcRenderer.invoke('select-files'),
  selectDirectory: () => ipcRenderer.invoke('select-directory'),
  expandPaths: (paths: string[]) => ipcRenderer.invoke('expand-paths', paths),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  setSettings: (settings: unknown) =>
    ipcRenderer.invoke('set-settings', settings),
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
});
