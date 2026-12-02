const assert = require('node:assert/strict');
const test = require('node:test');
const { isQaReviewComplete, qaJobProjectStatus, qaProjectStatus, qaReportStatusLabel } = require('./review-status.ts');

test('does not treat an empty or legacy report as complete without an explicit completion flag', () => {
  assert.equal(isQaReviewComplete({ reviewComplete: false }), false);
  assert.equal(isQaReviewComplete({}), false);
  assert.equal(qaProjectStatus({ findings: [], reviewComplete: false }), 'Needs review');
  assert.equal(qaProjectStatus({ findings: [] }), 'Needs review');
});

test('marks completed clean reports ready and reports findings as mistakes', () => {
  assert.equal(qaProjectStatus({ findings: [], reviewComplete: true }), 'Ready');
  assert.equal(qaProjectStatus({ findings: [{}], reviewComplete: true }), 'Mistake');
});

test('shows finding counts even when a report review is incomplete', () => {
  assert.equal(qaReportStatusLabel({ findings: [{}, {}], reviewComplete: false }), 'Review incomplete · 2 findings');
  assert.equal(qaReportStatusLabel({ findings: [], reviewComplete: false }), 'Review incomplete · 0 findings');
  assert.equal(qaReportStatusLabel({ findings: [{}], reviewComplete: true }), '1 mistake found');
  assert.equal(qaReportStatusLabel({ findings: [], reviewComplete: true }), '0 mistakes found');
});

test('keeps completed jobs with a review warning out of the ready state', () => {
  assert.equal(qaJobProjectStatus({ status: 'completed', issueCount: 0, errorMessage: 'QA review incomplete' }), 'Needs review');
  assert.equal(qaJobProjectStatus({ status: 'completed', issueCount: 0 }), 'Ready');
  assert.equal(qaJobProjectStatus({ status: 'completed', issueCount: 1 }), 'Mistake');
});
