declare module "write-file-atomic" {
  interface Options { encoding?: BufferEncoding }
  function writeFileAtomic(path: string, data: string, options?: Options): Promise<void>;
  export default writeFileAtomic;
}
