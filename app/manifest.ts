import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'M Lab Vox — PV de CSE',
    short_name: 'M Lab Vox',
    description: 'Retranscription et rédaction automatisée de PV de CSE',
    start_url: '/',
    display: 'standalone',
    background_color: '#020617',
    theme_color: '#2563eb',
    icons: [
      {
        src: '/logo-mlabvox.png',
        sizes: '512x512',
        type: 'image/png',
      },
    ],
  };
}
