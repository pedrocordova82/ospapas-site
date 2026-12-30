import { useState } from "react";

type GalleryVideoProps = {
  src: string;
  poster?: string;
  label: string;
  type?: string;
  describedBy?: string;
};

function pauseOnUnmount(video: HTMLVideoElement | null) {
  if (video) return () => video.pause();
}

export default function GalleryVideo({ src, poster, label, type = "video/mp4", describedBy }: GalleryVideoProps) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <p role="alert" className="px-12 text-center text-white">
        Não foi possível carregar o vídeo. Reabra a galeria para tentar novamente.
      </p>
    );
  }

  return (
    <video
      ref={pauseOnUnmount}
      controls
      controlsList="nodownload"
      playsInline
      preload={src.startsWith("https://") ? "none" : "metadata"}
      poster={poster}
      aria-label={label}
      aria-describedby={describedBy}
      onError={() => setFailed(true)}
      className="max-h-full max-w-full rounded-lg border border-white/10 bg-black object-contain shadow-2xl shadow-black/60"
    >
      <source src={src} type={type} />
      Seu navegador não oferece suporte à reprodução deste vídeo.
    </video>
  );
}
