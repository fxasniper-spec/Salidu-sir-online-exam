/**
 * Exam Portal — Landing Sections Config & Interactions
 * Edit placeholder stats, contact info, social links, module/exam previews,
 * testimonials, and FAQs right here in LANDING_CONFIG.
 */
(function () {
  'use strict';

  var LANDING_CONFIG = {
    whatsappNumber: '94700000000', // Replace with your WhatsApp number (country code + number, no +)
    whatsappMessage: 'Hello, I would like to enquire about upcoming classes and exams.',
    contact: {
      phone: '+94 70 000 0000',
      email: 'contact@example.com',
      location: 'Islandwide Online Classes & Study Support'
    },
    social: {
      facebook: 'https://facebook.com/',
      youtube: 'https://youtube.com/',
      whatsapp: '' // Auto-filled from whatsappNumber if empty
    },
    links: {
      signIn: './portal/index.html',
      classModules: './portal/index.html?section=modules',
      onlineExams: './portal/index.html?section=exams',
      studentPortal: './portal/index.html?section=portal',
      enrol: '#enrol'
    },
    // Editable placeholder counts for the Deep Green Stats Strip
    stats: [
      { id: 'stat-students', target: 1200, suffix: '+', label: 'Registered Students' },
      { id: 'stat-lessons', target: 85, suffix: '+', label: 'Recorded Lessons' },
      { id: 'stat-exams', target: 40, suffix: '+', label: 'Online Exams' },
      { id: 'stat-papers', target: 120, suffix: '+', label: 'Practice Papers' }
    ]
  };

  window.LANDING_CONFIG = LANDING_CONFIG;

  // Build WhatsApp URL once
  var waUrl =
    LANDING_CONFIG.social.whatsapp ||
    'https://wa.me/' +
      LANDING_CONFIG.whatsappNumber +
      '?text=' +
      encodeURIComponent(LANDING_CONFIG.whatsappMessage);

  // Hydrate editable contact & social links
  function hydrateEditableLinks() {
    document.querySelectorAll('[data-whatsapp-link]').forEach(function (el) {
      el.setAttribute('href', waUrl);
    });

    var phoneEl = document.querySelector('[data-contact="phone"]');
    if (phoneEl) phoneEl.textContent = LANDING_CONFIG.contact.phone;

    var emailEl = document.querySelector('[data-contact="email"]');
    if (emailEl) emailEl.textContent = LANDING_CONFIG.contact.email;

    var locEl = document.querySelector('[data-contact="location"]');
    if (locEl) locEl.textContent = LANDING_CONFIG.contact.location;

    var fbEl = document.querySelector('[data-social="facebook"]');
    if (fbEl) fbEl.setAttribute('href', LANDING_CONFIG.social.facebook);

    var ytEl = document.querySelector('[data-social="youtube"]');
    if (ytEl) ytEl.setAttribute('href', LANDING_CONFIG.social.youtube);

    // Sync portal buttons in new sections with existing portal navigation
    document.querySelectorAll('[data-section-portal]').forEach(function (el) {
      var target = el.getAttribute('data-section-portal');
      var url = LANDING_CONFIG.links[target] || LANDING_CONFIG.links.signIn;
      el.setAttribute('href', url);
    });
  }

  // Smooth Scroll Animations via IntersectionObserver
  function initScrollReveal() {
    var revealEls = document.querySelectorAll('.scroll-reveal');
    if (!revealEls.length) return;

    var prefersReduced =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced || !('IntersectionObserver' in window)) {
      revealEls.forEach(function (el) {
        el.classList.add('is-visible');
      });
      return;
    }

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: '0px 0px -30px 0px' }
    );

    revealEls.forEach(function (el) {
      observer.observe(el);
    });
  }

  // Animated Stat Counters in Deep Green Strip
  function initStatCounters() {
    var strip = document.getElementById('stats');
    if (!strip) return;

    var hasAnimated = false;
    var prefersReduced =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function renderFinalStats() {
      LANDING_CONFIG.stats.forEach(function (item) {
        var el = document.getElementById(item.id);
        if (el) {
          el.textContent = item.target.toLocaleString() + (item.suffix || '');
        }
      });
    }

    function runCounters() {
      if (hasAnimated) return;
      hasAnimated = true;

      if (prefersReduced) {
        renderFinalStats();
        return;
      }

      var duration = 1100;
      var startTime = performance.now();

      function tick(now) {
        var progress = Math.min((now - startTime) / duration, 1);
        var eased = 1 - Math.pow(1 - progress, 3);

        LANDING_CONFIG.stats.forEach(function (item) {
          var el = document.getElementById(item.id);
          if (!el) return;
          var current = Math.round(item.target * eased);
          el.textContent = current.toLocaleString() + (item.suffix || '');
        });

        if (progress < 1) {
          requestAnimationFrame(tick);
        } else {
          renderFinalStats();
        }
      }

      requestAnimationFrame(tick);
    }

    if (!('IntersectionObserver' in window)) {
      renderFinalStats();
      return;
    }

    var statsObserver = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            runCounters();
            statsObserver.disconnect();
          }
        });
      },
      { threshold: 0.25 }
    );

    statsObserver.observe(strip);
  }

  // FAQ Accordion (smooth expand/collapse)
  function initFaqAccordion() {
    var faqItems = document.querySelectorAll('.faq-item');
    if (!faqItems.length) return;

    faqItems.forEach(function (item) {
      var trigger = item.querySelector('.faq-trigger');
      if (!trigger) return;

      trigger.addEventListener('click', function () {
        var isAlreadyOpen = item.classList.contains('is-open');

        // Close others for a clean single-open accordion experience
        faqItems.forEach(function (other) {
          other.classList.remove('is-open');
          var otherBtn = other.querySelector('.faq-trigger');
          if (otherBtn) otherBtn.setAttribute('aria-expanded', 'false');
        });

        if (!isAlreadyOpen) {
          item.classList.add('is-open');
          trigger.setAttribute('aria-expanded', 'true');
        }
      });
    });
  }

  // Back-to-Top Button Visibility & Smooth Scroll
  function initBackToTop() {
    var btn = document.getElementById('back-to-top-btn');
    if (!btn) return;

    function updateVisibility() {
      if (window.scrollY > 420) {
        btn.classList.add('is-visible');
      } else {
        btn.classList.remove('is-visible');
      }
    }

    window.addEventListener('scroll', updateVisibility, { passive: true });
    updateVisibility();

    btn.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  hydrateEditableLinks();
  initScrollReveal();
  initStatCounters();
  initFaqAccordion();
  initBackToTop();
})();
