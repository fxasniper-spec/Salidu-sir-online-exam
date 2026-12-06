/* ==========================================================================
   SALIDU MADUKRISHAN — SHARED SITE CONFIGURATION
   Centralized source of truth for brand details, teacher info, institutes,
   media paths, and design tokens across the public landing page and portal.
   ========================================================================== */
(function (global) {
  'use strict';

  var SITE_CONFIG = {
    supabase: {
      url: 'https://ambzljoujgrubdzydyhs.supabase.co',
      publishableKey: 'sb_publishable_OpNR3OJm2-tl1zu1J8ZzuQ_PXWrXvQz'
    },
    teacherName: 'සලිදු මදුක්‍රිශාන්',
    teacherNameEn: 'Salidu Madukrishan',
    brandName: 'සලිදු මදුක්‍රිශාන් | මාර්ගගත විභාග ද්වාරය',
    brandShort: 'සලිදු මදුක්‍රිශාන්',
    subject: 'උසස් පෙළ සිංහල',
    subjectEn: 'G.C.E. A/L Sinhala',
    courseTitle: 'උසස් පෙළ සිංහල සිද්ධාන්ත',
    tagline: 'පරපුරක් එතෙර කළ විශ්වාසය',
    academicYear: '2027–2028 A/L',

    phone: '071 9548 350',
    phoneIntl: '+94 71 954 8350',
    whatsappNumber: '94719548350',
    whatsappUrl: 'https://wa.me/94719548350',
    email: '',
    facebookUrl: '',
    youtubeUrl: '',
    websiteUrl: '',

    institutes: ['ගුරුමණ්ඩල', 'Znergy'],
    location: 'ගුරුමණ්ඩල · Znergy · දිවයින පුරා මාර්ගගත පන්ති',

    monogramLeft: 'ස',
    monogramRight: '',

    portalPhoto: '/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.15.26_AM_620c924f.jpeg',
    heroCutoutPhoto: '/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.15.39_AM_bcab8cde.jpeg',
    fallbackPhoto: '/assets/teacher-placeholder.svg',

    theme: {
      cream: '#FBF7EC',
      cream2: '#F3EEDC',
      paper: '#FFFDF7',
      green900: '#1F3D2B',
      green700: '#2F5A40',
      green500: '#5B7355',
      green100: '#E4EBDD',
      gold: '#C9953A',
      goldSoft: '#F1E2BE',
      text: '#1F2A24',
      muted: '#6B7568'
    }
  };

  global.SITE_CONFIG = SITE_CONFIG;
})(window);
