declare module "sherpa-onnx-node" {
  const sherpa_onnx: any;
  export default sherpa_onnx;
}

declare module "node-record-lpcm16" {
  interface RecordOptions {
    sampleRate?: number;
    channels?: number;
    audioType?: string;
    recorder?: string;
  }

  interface Recording {
    stream(): NodeJS.ReadableStream;
    stop(): void;
    pause(): void;
    resume(): void;
  }

  function record(options?: RecordOptions): Recording;
  export default { record };
}
