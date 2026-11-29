import React, { useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Briefcase,
  Building2,
  CheckCircle2,
  MapPin,
  Clock,
  Bookmark,
  BookmarkCheck,
  Send,
  Calendar,
  DollarSign,
  GraduationCap,
  Award,
  Cpu,
  Layers,
  Globe,
  Share2,
  ArrowLeft,
  X,
  AlertCircle,
  FileCheck2,
  ExternalLink,
} from 'lucide-react';
import { opportunityService } from '../../services/opportunityService';
import { useToast } from '../../components/ui/Toast';
import { getErrorMessage } from '../../utils/errorMessage';
import { toSafeExternalUrl } from '../../utils/courseUi';

export default function JobDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [isApplyModalOpen, setIsApplyModalOpen] = useState(false);
  const [coverNote, setCoverNote] = useState('');
  const [resumeUrl, setResumeUrl] = useState('');

  const {
    data: job,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['job-detail', id],
    queryFn: () => opportunityService.getOpportunityById(id),
    enabled: !!id,
  });

  // Toggle Save Mutation
  const toggleSaveMutation = useMutation({
    mutationFn: async () => {
      if (job?.isSaved) {
        return opportunityService.unsaveJob(id);
      } else {
        return opportunityService.saveJob(id);
      }
    },
    onSuccess: () => {
      toast.success(
        job?.isSaved ? 'Job removed from saved' : 'Job bookmarked to saved list!'
      );
      queryClient.invalidateQueries({ queryKey: ['job-detail', id] });
      queryClient.invalidateQueries({ queryKey: ['saved-jobs'] });
    },
  });

  // Apply Mutation
  const applyMutation = useMutation({
    mutationFn: () =>
      opportunityService.applyToJob(id, {
        coverNote,
        resumeUrl,
      }),
    onSuccess: () => {
      toast.success('Application submitted successfully to employer!');
      setIsApplyModalOpen(false);
      queryClient.invalidateQueries({ queryKey: ['job-detail', id] });
      queryClient.invalidateQueries({ queryKey: ['my-applications'] });
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'Failed to submit application'));
    },
  });

  if (isLoading) {
    return (
      <div className="max-w-5xl mx-auto px-4 py-20 flex flex-col items-center justify-center space-y-3 min-h-[60vh]">
        <div className="w-10 h-10 border-2 border-brand-mint/20 border-t-brand-mint rounded-full animate-spin" />
        <p className="text-xs font-semibold text-text-muted uppercase tracking-wider">
          Loading job details...
        </p>
      </div>
    );
  }

  if (error || !job) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20 text-center space-y-4">
        <div className="w-16 h-16 mx-auto rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-400">
          <AlertCircle className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-bold text-text-primary">Job Not Found</h2>
        <p className="text-xs text-text-muted">
          This infrastructure job may have expired, been closed, or does not exist.
        </p>
        <Link
          to="/jobs"
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand-mint text-brand-navy font-bold text-xs"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Jobs</span>
        </Link>
      </div>
    );
  }

  const org = job.organization || {};
  const isVerified = org.isVerified || org.verificationStatus === 'VERIFIED';
  const hasApplied = job.hasApplied;

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Back button */}
      <div>
        <Link
          to="/jobs"
          className="inline-flex items-center gap-1.5 text-xs text-text-muted hover:text-text-primary transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Jobs Board</span>
        </Link>
      </div>

      {/* ── Main Job Header ── */}
      <div className="p-8 rounded-3xl bg-surface-card border border-border shadow-2xl relative overflow-hidden">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-6 relative z-10">
          <div className="flex items-start gap-5">
            {/* Logo */}
            <div className="w-16 h-16 rounded-2xl bg-surface-elevated border border-border flex items-center justify-center overflow-hidden shrink-0 shadow-lg">
              {org.logo ? (
                <img src={org.logo} alt={org.name} className="w-full h-full object-cover" />
              ) : (
                <Building2 className="w-8 h-8 text-brand-mint" />
              )}
            </div>

            <div className="space-y-1.5">
              <h1 className="text-2xl sm:text-3xl font-heading font-extrabold text-text-primary tracking-tight">
                {job.title}
              </h1>

              {/* Company line with Verified badge */}
              <div className="flex items-center gap-2 flex-wrap">
                {org.slug ? (
                  <Link
                    to={`/businesses/${org.slug}`}
                    className="font-bold text-sm text-brand-primary dark:text-brand-mint hover:underline"
                  >
                    {org.name}
                  </Link>
                ) : (
                  <span className="font-bold text-sm text-brand-primary dark:text-brand-mint">{org.name}</span>
                )}

                {isVerified && (
                  <span className="flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Verified</span>
                  </span>
                )}
              </div>

              {/* Meta line */}
              <div className="flex items-center gap-3 text-xs text-text-muted flex-wrap pt-1">
                {job.location && (
                  <span className="flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-text-faint" />
                    <span>{job.location}</span>
                  </span>
                )}
                <span>•</span>
                <span className="px-2 py-0.5 rounded-md bg-surface-elevated border border-border text-text-secondary font-semibold">
                  {job.workMode || 'On-site'}
                </span>
                <span>•</span>
                <span className="px-2 py-0.5 rounded-md bg-surface-elevated border border-border text-text-secondary font-semibold">
                  {job.jobType || 'Full-time'}
                </span>
                <span>•</span>
                <span>
                  {job.minYearsExperience}–{job.maxYearsExperience} yrs experience
                </span>
              </div>
            </div>
          </div>

          {/* Action CTAs */}
          <div className="flex items-center gap-3 shrink-0 self-stretch sm:self-auto justify-end">
            <button
              onClick={() => toggleSaveMutation.mutate()}
              className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-surface-elevated hover:bg-surface-elevated/80 text-xs font-semibold text-text-primary border border-border transition-all cursor-pointer min-h-[44px]"
            >
              {job.isSaved ? (
                <>
                  <BookmarkCheck className="w-4 h-4 text-brand-primary dark:text-brand-mint" />
                  <span>Saved</span>
                </>
              ) : (
                <>
                  <Bookmark className="w-4 h-4 text-text-muted" />
                  <span>Save Job</span>
                </>
              )}
            </button>

            {hasApplied ? (
              <span className="flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border border-cyan-500/30 font-bold text-xs min-h-[44px]">
                <FileCheck2 className="w-4 h-4" />
                <span>Applied</span>
              </span>
            ) : (
              <button
                onClick={() => setIsApplyModalOpen(true)}
                className="zn-btn-primary min-h-[44px] rounded-2xl px-6 py-2.5 font-extrabold text-xs shadow-lg transition-all cursor-pointer flex items-center gap-2"
              >
                <Send className="w-4 h-4" />
                <span>Apply Now</span>
              </button>
            )}
          </div>
        </div>

        {/* Quick Highlights Bar */}
        <div className="mt-8 pt-6 border-t border-border grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <span className="text-[11px] text-text-muted block">Discipline</span>
            <span className="font-semibold text-text-primary mt-0.5 block">{job.discipline}</span>
          </div>
          <div>
            <span className="text-[11px] text-text-muted block">Infrastructure Sector</span>
            <span className="font-semibold text-text-primary mt-0.5 block">
              {job.infrastructureSector}
            </span>
          </div>
          <div>
            <span className="text-[11px] text-text-muted block">Compensation</span>
            <span className="font-semibold text-emerald-700 dark:text-brand-mint mt-0.5 block">
              {job.salaryMin && job.salaryMax
                ? `${job.currency} ${job.salaryMin.toLocaleString()} – ${job.salaryMax.toLocaleString()}`
                : 'Competitive Industry Standards'}
            </span>
          </div>
          <div>
            <span className="text-[11px] text-text-muted block">Application Deadline</span>
            <span className="font-semibold text-text-primary mt-0.5 block">
              {job.applicationDeadline
                ? new Date(job.applicationDeadline).toLocaleDateString()
                : 'Open until filled'}
            </span>
          </div>
        </div>
      </div>

      {/* ── Content Grid: Details & Company Sidebar ── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Main Details (Left 2 cols) */}
        <div className="lg:col-span-2 space-y-8">
          {/* About the Role */}
          <div className="space-y-3">
            <h3 className="text-base font-bold font-heading text-text-primary flex items-center gap-2">
              <Briefcase className="w-4 h-4 text-brand-mint" />
              <span>About the Role</span>
            </h3>
            <p className="text-sm text-text-secondary leading-relaxed whitespace-pre-line">
              {job.description || job.responsibilities}
            </p>
          </div>

          {/* Key Responsibilities */}
          {job.responsibilities && (
            <div className="space-y-3">
              <h3 className="text-base font-bold font-heading text-text-primary flex items-center gap-2">
                <Layers className="w-4 h-4 text-cyan-400" />
                <span>Responsibilities</span>
              </h3>
              <div className="p-5 rounded-2xl bg-surface-elevated/30 border border-border text-sm text-text-secondary leading-relaxed whitespace-pre-line">
                {job.responsibilities}
              </div>
            </div>
          )}

          {/* Requirements */}
          {job.requirements && (
            <div className="space-y-3">
              <h3 className="text-base font-bold font-heading text-text-primary flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-brand-mint" />
                <span>Requirements & Experience</span>
              </h3>
              <div className="p-5 rounded-2xl bg-surface-elevated/30 border border-border text-sm text-text-secondary leading-relaxed whitespace-pre-line">
                {job.requirements}
              </div>
            </div>
          )}

          {/* Software Requirements */}
          <div className="space-y-3">
            <h3 className="text-base font-bold font-heading text-text-primary flex items-center gap-2">
              <Cpu className="w-4 h-4 text-violet-400" />
              <span>Structured Software Requirements</span>
            </h3>
            <div className="p-5 rounded-2xl bg-surface-elevated/30 border border-border space-y-4">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-400 block mb-2">
                  Required Software (Must-have)
                </span>
                <div className="flex flex-wrap gap-2">
                  {job.requiredSoftware?.length > 0 ? (
                    job.requiredSoftware.map((sw) => (
                      <span
                        key={sw}
                        className="px-3 py-1.5 rounded-xl bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 text-xs font-semibold"
                      >
                        {sw}
                      </span>
                    ))
                  ) : (
                    <span className="text-xs text-text-muted">General tools as required</span>
                  )}
                </div>
              </div>

              {job.preferredSoftware?.length > 0 && (
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-violet-400 block mb-2">
                    Preferred Software (Advantageous)
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {job.preferredSoftware.map((sw) => (
                      <span
                        key={sw}
                        className="px-3 py-1.5 rounded-xl bg-violet-500/15 text-violet-300 border border-violet-500/30 text-xs font-semibold"
                      >
                        {sw}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Skills Requirements */}
          <div className="space-y-3">
            <h3 className="text-base font-bold font-heading text-text-primary flex items-center gap-2">
              <Award className="w-4 h-4 text-brand-mint" />
              <span>Skills Taxonomy</span>
            </h3>
            <div className="p-5 rounded-2xl bg-surface-elevated/30 border border-border space-y-4">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 block mb-2">
                  Required Skills
                </span>
                <div className="flex flex-wrap gap-2">
                  {job.requiredSkills?.map((sk) => (
                    <span
                      key={sk}
                      className="px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-xs font-semibold"
                    >
                      {sk}
                    </span>
                  ))}
                </div>
              </div>

              {job.preferredSkills?.length > 0 && (
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted block mb-2">
                    Preferred Skills
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {job.preferredSkills.map((sk) => (
                      <span
                        key={sk}
                        className="px-3 py-1.5 rounded-xl bg-surface-elevated text-text-secondary border border-border text-xs font-medium"
                      >
                        {sk}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Education & Certifications */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-5 rounded-2xl bg-surface-elevated/30 border border-border space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-text-muted flex items-center gap-1.5">
                <GraduationCap className="w-4 h-4 text-brand-mint" />
                <span>Education</span>
              </h4>
              <p className="text-sm font-semibold text-text-primary">
                {job.requiredEducation || 'Degree / Diploma in Engineering or relevant field'}
              </p>
            </div>

            <div className="p-5 rounded-2xl bg-surface-elevated/30 border border-border space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-text-muted flex items-center gap-1.5">
                <Award className="w-4 h-4 text-brand-mint" />
                <span>Certifications</span>
              </h4>
              <div className="flex flex-wrap gap-1.5">
                {job.requiredCertifications?.length > 0 ? (
                  job.requiredCertifications.map((c) => (
                    <span
                      key={c}
                      className="px-2.5 py-1 rounded-lg bg-surface-elevated text-xs font-medium text-text-primary border border-border"
                    >
                      {c}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-text-muted">None required</span>
                )}
              </div>
            </div>
          </div>

          {/* Benefits */}
          {job.benefits && (
            <div className="space-y-3">
              <h3 className="text-base font-bold font-heading text-text-primary">
                Benefits & Perks
              </h3>
              <p className="text-sm text-text-secondary leading-relaxed whitespace-pre-line p-5 rounded-2xl bg-surface-elevated/30 border border-border">
                {job.benefits}
              </p>
            </div>
          )}
        </div>

        {/* Company & Context Sidebar (Right 1 col) */}
        <div className="space-y-6">
          {/* About the Company */}
          <div className="p-6 rounded-3xl bg-surface-card border border-border space-y-4">
            <h3 className="text-base font-bold font-heading text-text-primary">
              About the Employer
            </h3>

            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-surface-elevated border border-border flex items-center justify-center overflow-hidden shrink-0">
                {org.logo ? (
                  <img src={org.logo} alt={org.name} className="w-full h-full object-cover" />
                ) : (
                  <Building2 className="w-6 h-6 text-brand-mint" />
                )}
              </div>
              <div>
                <h4 className="font-bold text-sm text-text-primary">{org.name}</h4>
                <span className="text-xs text-text-muted">{org.industry}</span>
              </div>
            </div>

            <p className="text-xs text-text-muted leading-relaxed line-clamp-4">
              {org.description || 'Specialized infrastructure engineering organization.'}
            </p>

            {toSafeExternalUrl(org.website) && (
              <a
                href={toSafeExternalUrl(org.website)}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 text-xs text-brand-mint hover:underline font-semibold"
              >
                <Globe className="w-3.5 h-3.5" />
                <span>Visit Company Website</span>
              </a>
            )}

            {org.slug && (
              <div className="pt-2">
                <Link
                  to={`/businesses/${org.slug}`}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-surface-elevated hover:bg-surface-elevated/80 border border-border text-xs font-semibold text-text-primary transition-colors"
                >
                  <span>View Company Profile</span>
                  <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
            )}
          </div>

          {/* Other Jobs from this Business */}
          {job.otherJobs && job.otherJobs.length > 0 && (
            <div className="p-6 rounded-3xl bg-surface-card border border-border space-y-4">
              <h3 className="text-sm font-bold font-heading text-text-primary uppercase tracking-wider">
                More Jobs from {org.name}
              </h3>
              <div className="space-y-3">
                {job.otherJobs.map((oj) => (
                  <Link
                    key={oj._id}
                    to={`/jobs/${oj._id}`}
                    className="block p-3.5 rounded-xl bg-surface-elevated/30 hover:bg-surface-elevated/80 border border-border transition-all"
                  >
                    <h5 className="font-bold text-xs text-text-primary line-clamp-1">{oj.title}</h5>
                    <p className="text-[11px] text-text-muted mt-1">
                      {oj.location} • {oj.workMode}
                    </p>
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Apply Now Modal ── */}
      {isApplyModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
          <div className="relative w-full max-w-lg bg-surface-card border border-border rounded-3xl shadow-2xl p-6 sm:p-8 text-text-primary space-y-5">
            <div className="flex items-start justify-between pb-4 border-b border-border">
              <div>
                <h3 className="text-lg font-bold font-heading text-text-primary">Apply for {job.title}</h3>
                <p className="text-xs text-brand-mint font-semibold mt-0.5">{org.name}</p>
              </div>
              <button
                onClick={() => setIsApplyModalOpen(false)}
                className="p-1.5 rounded-xl text-text-muted hover:text-text-primary hover:bg-surface-elevated"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              <div>
                <label className="block text-text-primary font-semibold mb-1.5">
                  Portfolio / Resume URL <span className="text-brand-mint">*</span>
                </label>
                <input
                  type="url"
                  required
                  value={resumeUrl}
                  onChange={(e) => setResumeUrl(e.target.value)}
                  placeholder="https://drive.google.com/... or your personal site"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-elevated border border-border text-sm text-text-primary placeholder-text-muted/50 outline-none focus:border-brand-mint"
                />
              </div>

              <div>
                <label className="block text-text-primary font-semibold mb-1.5">
                  Cover Note / Engineering Highlights
                </label>
                <textarea
                  rows={4}
                  value={coverNote}
                  onChange={(e) => setCoverNote(e.target.value)}
                  placeholder="Briefly state your relevant infrastructure project experience and software expertise..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-elevated border border-border text-sm text-text-primary placeholder-text-muted/50 outline-none focus:border-brand-mint resize-none"
                />
              </div>

              <div className="p-3.5 rounded-xl bg-surface-elevated/40 border border-border text-[11px] text-text-muted leading-relaxed">
                By submitting this application, your verified Zeitnah profile and project portfolio will be made available to the hiring team at {org.name}.
              </div>
            </div>

            <div className="pt-4 border-t border-border flex items-center justify-end gap-3">
              <button
                onClick={() => setIsApplyModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-text-muted hover:text-text-primary"
              >
                Cancel
              </button>
              <button
                onClick={() => applyMutation.mutate()}
                disabled={applyMutation.isPending || !resumeUrl.trim()}
                className="px-6 py-2.5 rounded-xl bg-brand-mint text-brand-navy font-bold text-xs shadow-lg shadow-brand-mint/20 hover:opacity-90 disabled:opacity-50 transition-all cursor-pointer"
              >
                {applyMutation.isPending ? 'Submitting...' : 'Submit Application'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Mobile Sticky Bottom Action Bar ── */}
      <div className="sm:hidden fixed bottom-[calc(env(safe-area-inset-bottom,0px)+58px)] inset-x-0 z-30 p-3 bg-surface-card/95 backdrop-blur-xl border-t border-border shadow-2xl flex items-center gap-3">
        <button
          type="button"
          onClick={() => toggleSaveMutation.mutate()}
          aria-label={job.isSaved ? "Saved" : "Save job"}
          className="p-3 rounded-xl bg-surface-elevated border border-border text-text-primary flex items-center justify-center min-w-[44px] min-h-[44px] touch-manipulation cursor-pointer"
        >
          {job.isSaved ? (
            <BookmarkCheck className="w-5 h-5 text-brand-mint" />
          ) : (
            <Bookmark className="w-5 h-5 text-text-muted" />
          )}
        </button>

        {hasApplied ? (
          <div className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-bold text-xs min-h-[44px]">
            <FileCheck2 className="w-4 h-4" />
            <span>Application Submitted</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setIsApplyModalOpen(true)}
            className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl zn-btn-primary font-bold text-xs min-h-[44px] touch-manipulation cursor-pointer"
          >
            <Send className="w-4 h-4" />
            <span>Apply for this Role</span>
          </button>
        )}
      </div>
    </div>
  );
}
