"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";

type PhilanthropyVideoCarouselProps = {
  actionTitle: string;
  videos: {
    src: string;
    poster?: string;
    label?: string;
  }[];
  previewLimit?: number;
  previewGridVariant?: "default" | "compact" | "bounded";
  completeGalleryAriaLabel?: string;
};

const previewGridClasses = {
  default: "mt-5 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4",
  compact: "mt-5 grid max-w-48 grid-cols-1 gap-4 sm:max-w-[25rem] sm:grid-cols-2",
  bounded: "mt-5 grid max-w-[30rem] grid-cols-2 gap-3 sm:gap-4 lg:max-w-4xl lg:grid-cols-4",
};

export function PhilanthropyVideoCarousel({
  actionTitle,
  videos,
  previewLimit,
  previewGridVariant = "default",
  completeGalleryAriaLabel,
}: PhilanthropyVideoCarouselProps) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);
  const isOpen = selectedIndex !== null;
  const visibleVideos = previewLimit ? videos.slice(0, previewLimit) : videos;
  const hasCompleteVideoCta = previewLimit ? videos.length > previewLimit : false;
  const showPreviewLabels = previewGridVariant !== "compact";

  const closeModal = useCallback(() => {
    setSelectedIndex(null);
    window.requestAnimationFrame(() => lastTriggerRef.current?.focus());
  }, []);

  const showPrevious = useCallback(() => {
    setSelectedIndex((current) => {
      if (current === null) return null;
      return current === 0 ? videos.length - 1 : current - 1;
    });
  }, [videos.length]);

  const showNext = useCallback(() => {
    setSelectedIndex((current) => {
      if (current === null) return null;
      return current === videos.length - 1 ? 0 : current + 1;
    });
  }, [videos.length]);

  useEffect(() => {
    if (!isOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();

    // Os atalhos de vídeo só ficam ativos enquanto o modal estiver aberto.
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeModal();
      if (event.key === "ArrowLeft") showPrevious();
      if (event.key === "ArrowRight") showNext();
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [closeModal, isOpen, showNext, showPrevious]);

  const openModal = (index: number, trigger: HTMLButtonElement) => {
    lastTriggerRef.current = trigger;
    setSelectedIndex(index);
  };

  const openCompleteVideoGallery = (trigger: HTMLButtonElement) => {
    lastTriggerRef.current = trigger;
    setSelectedIndex(0);
  };

  const renderVideoButton = (video: (typeof videos)[number], videoIndex: number, showLabel = false) => (
    <button
      key={video.src}
      type="button"
      onClick={(event) => openModal(videoIndex, event.currentTarget)}
      aria-label={`Abrir ${video.label ?? `vídeo ${videoIndex + 1}`} de ${actionTitle}`}
      className="group relative aspect-[9/16] w-full overflow-hidden rounded-lg border border-white/10 bg-black text-left shadow-lg shadow-black/20 transition hover:border-[color:var(--color-gold-500)]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-gold-500)] focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--color-bg-950)]"
    >
      {video.poster ? (
        <Image
          src={video.poster}
          alt=""
          fill
          sizes="(min-width: 1024px) 224px, (min-width: 640px) 240px, 50vw"
          className="pointer-events-none object-cover opacity-80 transition duration-300 group-hover:scale-[1.03] group-hover:opacity-100 group-focus-visible:scale-[1.03] group-focus-visible:opacity-100"
        />
      ) : null}
      <span className="absolute inset-0 bg-black/20 transition group-hover:bg-black/10 group-focus-visible:bg-black/10" />
      <span className="absolute left-1/2 top-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[color:var(--color-gold-500)]/70 bg-black/65 text-xl text-[color:var(--color-gold-500)] transition group-hover:scale-105 group-hover:bg-black/80">
        ▶
      </span>
      {showLabel || !video.poster ? (
        <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-3 pb-3 pt-10 text-xs font-semibold uppercase tracking-[0.12em] text-white">
          {video.label ?? `Vídeo ${String(videoIndex + 1).padStart(2, "0")}`}
        </span>
      ) : null}
    </button>
  );

  return (
    <>
      {previewLimit ? (
        <div className={previewGridClasses[previewGridVariant]}>
          {visibleVideos.map((video, videoIndex) => renderVideoButton(video, videoIndex, showPreviewLabels))}
        </div>
      ) : (
        <div className="-mx-4 mt-5 overflow-x-auto px-4 pb-3 [scrollbar-color:rgba(242,183,5,0.45)_rgba(255,255,255,0.08)] [scrollbar-width:thin] sm:-mx-6 sm:px-6 lg:mx-0 lg:px-0">
          <div className="flex w-max snap-x snap-mandatory gap-4">
            {visibleVideos.map((video, videoIndex) => (
              <div key={video.src} className="w-40 shrink-0 snap-start sm:w-48">
                {renderVideoButton(video, videoIndex)}
              </div>
            ))}
          </div>
        </div>
      )}

      {hasCompleteVideoCta ? (
        <div className="mt-6 flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[color:var(--color-text-300)]">
            {videos.length} vídeos
          </p>
          <button
            type="button"
            onClick={(event) => openCompleteVideoGallery(event.currentTarget)}
            aria-label={completeGalleryAriaLabel ?? `Abrir todos os vídeos de ${actionTitle}`}
            className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-[color:var(--color-gold-500)] px-5 py-2.5 text-sm font-semibold uppercase tracking-[0.12em] text-[color:var(--color-gold-500)] transition hover:bg-[color:var(--color-gold-500)] hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-gold-500)] focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--color-bg-950)] sm:w-auto"
          >
            VER TODOS OS VÍDEOS
          </button>
        </div>
      ) : null}

      {selectedIndex !== null ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="philanthropy-video-modal-title"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90 p-4 backdrop-blur-sm"
          onClick={closeModal}
        >
          <h2 id="philanthropy-video-modal-title" className="sr-only">
            Vídeo da ação {actionTitle}
          </h2>

          <button
            ref={closeButtonRef}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              closeModal();
            }}
            aria-label="Fechar vídeo"
            className="absolute right-4 top-4 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/60 text-2xl leading-none text-white transition hover:border-[color:var(--color-gold-500)] hover:text-[color:var(--color-gold-500)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-gold-500)] sm:right-6 sm:top-6"
          >
            ×
          </button>

          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              showPrevious();
            }}
            aria-label="Vídeo anterior"
            className="absolute left-2 top-1/2 z-10 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full border border-white/20 bg-black/60 text-3xl leading-none text-white transition hover:border-[color:var(--color-gold-500)] hover:text-[color:var(--color-gold-500)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-gold-500)] sm:left-6"
          >
            ‹
          </button>

          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              showNext();
            }}
            aria-label="Próximo vídeo"
            className="absolute right-2 top-1/2 z-10 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full border border-white/20 bg-black/60 text-3xl leading-none text-white transition hover:border-[color:var(--color-gold-500)] hover:text-[color:var(--color-gold-500)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-gold-500)] sm:right-6"
          >
            ›
          </button>

          <div
            className="flex h-[82vh] w-[calc(100vw-5rem)] max-w-md items-center justify-center"
            onClick={(event) => event.stopPropagation()}
          >
            <video
              key={videos[selectedIndex].src}
              controls
              controlsList="nodownload"
              playsInline
              preload="metadata"
              aria-label={`Reprodução de ${videos[selectedIndex].label ?? `vídeo ${selectedIndex + 1}`} da ação ${actionTitle}`}
              className="max-h-full max-w-full rounded-lg border border-white/10 bg-black object-contain shadow-2xl shadow-black/60"
              {...(videos[selectedIndex].poster ? { poster: videos[selectedIndex].poster } : {})}
            >
              <source src={videos[selectedIndex].src} type="video/mp4" />
              Seu navegador não oferece suporte à reprodução deste vídeo.
            </video>
          </div>

          <p className="absolute bottom-4 rounded-full border border-white/15 bg-black/60 px-3 py-1 text-sm text-white sm:bottom-6">
            {selectedIndex + 1} / {videos.length}
          </p>
        </div>
      ) : null}
    </>
  );
}
