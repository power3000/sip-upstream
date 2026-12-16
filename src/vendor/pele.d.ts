export interface PeleRenderOptions {
  id?: string;
  maxWidth?: number;
  fontSize?: number;
  fontFamily?: string;
  [key: string]: unknown;
}

export interface PeleRenderResult {
  svg: string;
  type?: string;
  warnings?: string[];
}

export function render(source: string, options?: PeleRenderOptions): PeleRenderResult;
export function detectDiagramType(source: string): string | null;
