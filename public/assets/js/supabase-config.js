/**
 * Supabase Client Configuration (Public Browser Credentials)
 * Centralized in /assets/js/site-config.js (window.SITE_CONFIG.supabase).
 */
(function () {
  'use strict';

  var siteSupabase = (window.SITE_CONFIG && window.SITE_CONFIG.supabase) || {};
  window.SUPABASE_CONFIG = {
    url: siteSupabase.url || '',
    publishableKey: siteSupabase.publishableKey || ''
  };
})();
