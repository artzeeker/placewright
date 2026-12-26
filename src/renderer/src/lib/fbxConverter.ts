import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'

export async function convertFbxBufferToGlb(
  arrayBuffer: ArrayBuffer
): Promise<Uint8Array<ArrayBuffer>> {
  const loader = new FBXLoader()
  const group = loader.parse(arrayBuffer, '')
  const exporter = new GLTFExporter()

  const result = await new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      group,
      (output) => {
        if (output instanceof ArrayBuffer) {
          resolve(output)
        } else {
          reject(new Error('GLTFExporter did not produce a binary GLB buffer.'))
        }
      },
      (error) => {
        reject(error instanceof Error ? error : new Error(String(error)))
      },
      { binary: true }
    )
  })

  return new Uint8Array(result)
}
