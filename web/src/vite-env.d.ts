/// <reference types="vite/client" />

declare module "coordtransform" {
  export function wgs84togcj02(longitude: number, latitude: number): [number, number];
}
