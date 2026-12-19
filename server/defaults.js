'use strict';

// Starting values for Settings. Owners and managers can change them in the app.
module.exports = {
  settings: {
    shop: {
      name: 'Brenham Repair Center',
      address: '1404 W Main St, Brenham, TX 77833',
      phone: '(979) 836-0201',
      hours: 'Mon–Fri 8–5, Sat 8–noon'
    },
    tags: { min: 1000, max: 9999 },
    // Where each brand's warranty claims are filed. Fill in the real dealer-portal addresses.
    warranty_sites: {
      Toro: '', Scag: '', Exmark: '', EGO: '', ECHO: '', STIHL: ''
    },
    warranty_labor_rate: 95,
    report_emails: [],
    idle_lock_minutes: 15
  }
};
