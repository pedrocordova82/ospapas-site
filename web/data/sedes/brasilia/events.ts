import type { EventGalleryItem } from "@/components/ui/EventGalleryModal";
import { centroEspiritaAndreLuiz } from "@/data/filantropia/centro-espirita-andre-luiz";

const sedeAberta110426BasePath = "/images/brasilia/events/sede-aberta-11-04-26";
const visitaMcbda210326BasePath = "/images/brasilia/events/visita-mcbda-11-03-26";
const posseDiretoriaBasePath = "/images/brasilia/events/posse-diretoria-05-12-2026";
const posseDiretoriaVideoBaseUrl =
  "https://mcospapas.com.br/media-publica/brasilia/eventos/posse-diretoria-2026-12-05";

const posseDiretoriaImages = [
  `${posseDiretoriaBasePath}/imagem-01.webp`,
  `${posseDiretoriaBasePath}/imagem-02.webp`,
  `${posseDiretoriaBasePath}/imagem-03.webp`,
  `${posseDiretoriaBasePath}/imagem-04.webp`,
  `${posseDiretoriaBasePath}/imagem-05.webp`,
  `${posseDiretoriaBasePath}/imagem-06.webp`,
  `${posseDiretoriaBasePath}/imagem-07.webp`,
  `${posseDiretoriaBasePath}/imagem-08.webp`,
  `${posseDiretoriaBasePath}/imagem-09.webp`,
];

const posseDiretoriaImageAlts = [
  "Cardeal Kátia recebe o colete na passagem da Diretoria Regional, diante da bandeira do MC Os Papas",
  "Cardeal Kátia veste o colete diante da bandeira do MC Os Papas após assumir a Diretoria Regional",
  "Cardeal Kátia cumprimenta o Bispo Panthro durante a posse dele como Secretário",
  "Bispo Panthro olha para o colete ao lado de Kátia durante a posse como Secretário",
  "Bispo Panthro e Cardeal Kátia frente a frente diante da bandeira na posse do Secretário",
  "Cardeal Kátia e Cardeal Jotacê conversam durante a posse dele como Tesoureiro",
  "Cardeal Jotacê com as mãos junto ao colete, de frente para Kátia, durante a posse como Tesoureiro",
  "Cardeal Kátia aplaude ao lado do Cardeal Jotacê após a posse do Tesoureiro",
  "Integrantes do MC Os Papas e do MG Old Sailor posam juntos no pátio da sede parceira",
];

const sedeAberta110426Images = [
  `${sedeAberta110426BasePath}/imagem-01.jpeg`,
  `${sedeAberta110426BasePath}/imagem-02.jpeg`,
  `${sedeAberta110426BasePath}/imagem-03.jpeg`,
  `${sedeAberta110426BasePath}/imagem-04.jpeg`,
  `${sedeAberta110426BasePath}/imagem-05.jpeg`,
  `${sedeAberta110426BasePath}/imagem-06.jpeg`,
  `${sedeAberta110426BasePath}/imagem-07.jpeg`,
  `${sedeAberta110426BasePath}/imagem-08.jpeg`,
  `${sedeAberta110426BasePath}/imagem-09.jpeg`,
];

const sedeAberta110426ImageAlts = sedeAberta110426Images.map(
  () => "Integrantes e convidados durante a Sede Aberta da Regional Brasília em 11 de abril de 2026",
);

const visitaMcbda210326Images = [
  `${visitaMcbda210326BasePath}/imagem-01.jpeg`,
  `${visitaMcbda210326BasePath}/imagem-02.jpeg`,
  `${visitaMcbda210326BasePath}/imagem-03.jpeg`,
];

const visitaMcbda210326ImageAlts = visitaMcbda210326Images.map(
  () => "Integrantes do MC Os Papas Regional Brasília durante a visita ao aniversário do MC Bodes do Asfalto — Facção Taguatinga, em 21 de março de 2026",
);

export const brasiliaEvents: EventGalleryItem[] = [
  {
    id: "posse-diretoria-05-12-2026",
    title: "Posse da nova Diretoria da Regional Brasília",
    date: "5 de dezembro de 2026",
    location: "Brasília/DF • Sede do MG parceiro Old Sailor",
    description:
      "Em 5 de dezembro de 2026, na sede do MG parceiro Old Sailor, foi realizada a posse da nova Diretoria da Regional Brasília do MC Os Papas. A Cardeal Kátia assumiu como Diretora Regional, o Cardeal Jotacê como Tesoureiro e o Bispo Panthro como Secretário. O encontro registrou a passagem da diretoria e a confraternização com integrantes do MG Old Sailor.",
    coverImage: posseDiretoriaImages[0],
    coverImageAlt: posseDiretoriaImageAlts[0],
    coverImageFit: "contain",
    images: posseDiretoriaImages,
    imageAlts: posseDiretoriaImageAlts,
    videosAfterImageCount: 0,
    videos: [
      {
        src: `${posseDiretoriaVideoBaseUrl}/video-01-v1.mp4`,
        poster: `${posseDiretoriaBasePath}/poster-video-01.webp`,
        posterAlt: "Cardeal Kátia fala diante da bandeira do MC Os Papas",
        label: "Pronunciamento da Cardeal Kátia na posse da Diretoria Regional Brasília",
        type: "video/mp4",
      },
      {
        src: `${posseDiretoriaVideoBaseUrl}/video-02-v1.mp4`,
        poster: `${posseDiretoriaBasePath}/poster-video-02.webp`,
        posterAlt: "Cardeal Kátia recebe o colete diante da bandeira do MC Os Papas",
        label: "Cerimônia de passagem da Diretoria Regional Brasília para a Cardeal Kátia",
        type: "video/mp4",
      },
    ],
  },
  {
    ...centroEspiritaAndreLuiz,
    title: `Filantropia — ${centroEspiritaAndreLuiz.title}`,
    coverImage: centroEspiritaAndreLuiz.images[0],
    coverImageAlt: centroEspiritaAndreLuiz.imageAlts[0],
  },
  {
    id: "sede-aberta-11-04-26",
    title: "SEDE ABERTA",
    date: "11 DE ABRIL DE 2026",
    location: "Brasília",
    coverImage: sedeAberta110426Images[0],
    coverImageAlt: "Integrantes e convidados durante a Sede Aberta da Regional Brasília em 11 de abril de 2026",
    images: sedeAberta110426Images,
    imageAlts: sedeAberta110426ImageAlts,
    videos: [
      {
        src: `${sedeAberta110426BasePath}/video-01.mp4`,
        poster: sedeAberta110426Images[0],
        label: "Vídeo da Sede Aberta da Regional Brasília em 11 de abril de 2026",
        type: "video/mp4",
      },
      {
        src: `${sedeAberta110426BasePath}/video-02.mp4`,
        poster: sedeAberta110426Images[1],
        label: "Vídeo da Sede Aberta da Regional Brasília em 11 de abril de 2026",
        type: "video/mp4",
      },
      {
        src: `${sedeAberta110426BasePath}/video-03.mp4`,
        poster: sedeAberta110426Images[2],
        label: "Vídeo da Sede Aberta da Regional Brasília em 11 de abril de 2026",
        type: "video/mp4",
      },
      {
        src: `${sedeAberta110426BasePath}/video-04.mp4`,
        poster: sedeAberta110426Images[3],
        label: "Vídeo da Sede Aberta da Regional Brasília em 11 de abril de 2026",
        type: "video/mp4",
      },
      {
        src: `${sedeAberta110426BasePath}/video-05.mp4`,
        poster: sedeAberta110426Images[4],
        label: "Vídeo da Sede Aberta da Regional Brasília em 11 de abril de 2026",
        type: "video/mp4",
      },
      {
        src: `${sedeAberta110426BasePath}/video-06.mp4`,
        poster: sedeAberta110426Images[5],
        label: "Vídeo da Sede Aberta da Regional Brasília em 11 de abril de 2026",
        type: "video/mp4",
      },
      {
        src: `${sedeAberta110426BasePath}/video-07.mp4`,
        poster: sedeAberta110426Images[6],
        label: "Vídeo da Sede Aberta da Regional Brasília em 11 de abril de 2026",
        type: "video/mp4",
      },
    ],
  },
  {
    id: "visita-mcbda-21-03-26",
    title: "VISITA AO ANIVERSÁRIO DO MC BODES DO ASFALTO — FACÇÃO TAGUATINGA",
    date: "21 DE MARÇO DE 2026",
    coverImage: visitaMcbda210326Images[0],
    coverImageAlt: "Integrantes do MC Os Papas Regional Brasília durante a visita ao aniversário do MC Bodes do Asfalto — Facção Taguatinga, em 21 de março de 2026",
    images: visitaMcbda210326Images,
    imageAlts: visitaMcbda210326ImageAlts,
  },
  {
    id: "inauguracao-sede-14-03-26",
    title: "Inauguração da Nova Sede de Brasília",
    date: "14/03/2026",
    location: "Brasília",
    coverImage: "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-01.png",
    images: [
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-01.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-02.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-03.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-04.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-05.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-06.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-07.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-08.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-09.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-10.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-11.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-12.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-13.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-14.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-15.png",
      "/images/brasilia/events/inauguracao-sede-14-03-2026/imagem-16.png",
    ],
  },
  {
    id: "filantropia-15-04-25",
    title: "Filantropia",
    date: "15/04/2025",
    location: "Brasília",
    coverImage: "/images/brasilia/events/filantropia-15-04-2025/capa.jpg",
    images: [
      "/images/brasilia/events/filantropia-15-04-2025/imagem-01.jpg",
      "/images/brasilia/events/filantropia-15-04-2025/imagem-02.jpg",
      "/images/brasilia/events/filantropia-15-04-2025/imagem-03.jpg",
      "/images/brasilia/events/filantropia-15-04-2025/imagem-04.jpg",
      "/images/brasilia/events/filantropia-15-04-2025/imagem-05.jpg",
      "/images/brasilia/events/filantropia-15-04-2025/imagem-06.jpg",
    ],
  },
  {
    id: "bv-pad-bier-30-03-25",
    title: "BV Pad Bier",
    date: "30/03/2025",
    location: "Brasília",
    coverImage: "/images/brasilia/events/pad-bier-2025-03-30.jpg",
    images: [
      "/images/brasilia/events/pad-bier-2025-03-30.jpg",
      "/images/brasilia/events/pad-bier-2025-03-30.jpg",
      "/images/brasilia/events/pad-bier-2025-03-30.jpg",
    ],
  },
];
