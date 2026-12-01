'use strict'

// The electron package resolves to the platform executable path. dsh-notify
// loads this module only to discover that path; the shell itself lives in the
// main package so both halves always ship at the same version.
module.exports = require('electron')
