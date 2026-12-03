const assert = require('node:assert/strict');
const test = require('node:test');
const { isQaReviewComplete, pendingHumanReviewProjects, qaJobProjectStatus, qaProjectStatus, qaReportStatusLabel } = require('./review-status.ts');

test('does not treat an empty or legacy report as complete without an explicit completion flag', () => {
  assert.equal(isQaReviewComplete({ reviewComplete: false }), false);
  assert.equal(isQaReviewComplete({}), false);
  assert.equal(qaProjectStatus({ findings: [], reviewComplete: false }), 'Failed');
  assert.equal(qaProjectStatus({ findings: [] }), 'Failed');
});

test('marks completed clean reports ready and reports findings as mistakes', () => {
  assert.equal(qaProjectStatus({ findings: [], reviewComplete: true }), 'Ready');
  assert.equal(qaProjectStatus({ findings: [{}], reviewComplete: true }), 'Mistake');
});

test('uses Mistake or Failed for incomplete reports', () => {
  assert.equal(qaReportStatusLabel({ findings: [{}, {}], reviewComplete: false }), '2 mistakes found');
  assert.equal(qaReportStatusLabel({ findings: [], reviewComplete: false }), 'Failed');
  assert.equal(qaReportStatusLabel({ findings: [{}], reviewComplete: true }), '1 mistake found');
  assert.equal(qaReportStatusLabel({ findings: [], reviewComplete: true }), '0 mistakes found');
});

test('keeps completed jobs with a review warning out of the ready state', () => {
  assert.equal(qaJobProjectStatus({ status: 'completed', issueCount: 0, errorMessage: 'QA review incomplete' }), 'Failed');
  assert.equal(qaJobProjectStatus({ status: 'completed', issueCount: 0 }), 'Ready');
  assert.equal(qaJobProjectStatus({ status: 'completed', issueCount: 1 }), 'Mistake');
});

test('counts only actionable, unreviewed completed projects in the selected folder', () => {
  const projects = [
    { id: 'mistakes', folderId: 'folder-a', status: 'Mistake' },
    { id: 'clean', folderId: 'folder-a', status: 'Ready' },
    { id: 'other-folder', folderId: 'folder-b', status: 'Mistake' },
    { id: 'already-ready', folderId: 'folder-a', status: 'Mistake', reviewed: true },
    { id: 'in-progress', folderId: 'folder-a', status: 'In progress' },
    { id: 'failed', folderId: 'folder-a', status: 'Failed' },
    { id: 'shared', folderId: 'folder-a', status: 'Mistake', readOnly: true },
    { id: 'example', folderId: 'folder-a', status: 'Example', isExample: true },
  ];

  assert.deepEqual(pendingHumanReviewProjects(projects, 'folder-a').map(project => project.id), ['mistakes', 'clean']);
  assert.equal(pendingHumanReviewProjects(projects, 'folder-b').length, 1);
  assert.equal(pendingHumanReviewProjects(projects.map(project => project.id === 'mistakes' ? { ...project, reviewed: true } : project), 'folder-a').length, 1);
});
