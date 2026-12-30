import { useEffect, useRef, useState } from 'react';

import { zodResolver } from '@hookform/resolvers/zod';
import { Building2, GraduationCap, Link2, Mail, Phone, UserRound } from 'lucide-react';
import { Controller, useForm } from 'react-hook-form';

import { writeRefusal } from '@/api/write-refusal';
import { useDoctorProfile, useToast, type DoctorProfile } from '@/app/providers';
import { Grid } from '@/components/layout';
import { ProfilePhotoField, TagListField } from '@/components/patterns';
import { Input, Textarea } from '@/components/ui';
import { translateIfKey, useT, type TranslateFn } from '@/i18n';
import { isApiError } from '@/types/api';
import { dataUrlToBlob } from '@/utils/data-url';

import { useRecordProfileUpdateMutation } from '../api/useSettingsQueries';
import { ProfileCompletionWidget } from '../components/ProfileCompletionWidget';
import { SettingsCard } from '../components/SettingsCard';
import { StickySaveBar } from '../components/StickySaveBar';
import { selectProfileCompletion } from '../model/selectors';
import { FIELD_MAX_LENGTH, profileSchema, type ProfileFormValues } from '../schemas';

/**
 * Profile section — the doctor's professional identity. A validated
 * (RHF + Zod) editor over grouped cards, with an inline photo picker, a
 * chip-based languages editor, and the live Profile Completion widget in
 * the right rail. Unsaved edits raise the sticky save bar. The profile is the
 * app-wide DoctorProfileProvider — saving updates every surface at once.
 */

function toFormValues(profile: DoctorProfile): ProfileFormValues {
  return {
    photo: profile.photo,
    languages: [...profile.languages],
    fullName: profile.fullName,
    title: profile.title,
    specialty: profile.specialty,
    licenseNumber: profile.licenseNumber,
    employeeId: profile.employeeId,
    department: profile.department,
    hospital: profile.hospital,
    yearsOfExperience: profile.yearsOfExperience,
    biography: profile.biography,
    education: [...profile.education],
    certifications: [...profile.certifications],
    skills: [...profile.skills],
    linkedinUrl: profile.linkedinUrl,
    websiteUrl: profile.websiteUrl,
    emergencyContactName: profile.emergencyContactName,
    emergencyContactPhone: profile.emergencyContactPhone,
    contactEmail: profile.contactEmail,
    contactPhone: profile.contactPhone,
    officeLocation: profile.officeLocation,
    officeHours: profile.officeHours,
  };
}

/** Why a save failed, in the server's words where it gave some. */
function saveFailure(t: TranslateFn, error: unknown): string {
  if (isApiError(error) && error.kind === 'validation') {
    return Object.values(error.fieldErrors)[0]?.[0] ?? t('settings.profile.rejected');
  }
  return writeRefusal(error) ?? t('settings.profile.unchanged');
}

/**
 * Why a photo upload failed (NEW-13). The type and size rules are the
 * server's, so its own words are shown; a 503 is storage not being wired in
 * this deployment, which no retry by the doctor can fix.
 */
function photoFailure(t: TranslateFn, error: unknown): string {
  if (isApiError(error) && error.kind === 'validation') {
    return error.fieldErrors.photo?.[0] ?? t('settings.profile.imageRejected');
  }
  if (
    isApiError(error) &&
    (error.code === 'service_unavailable' || (error.kind === 'server' && error.ref === 'HTTP-503'))
  ) {
    return t('settings.profile.noStorage');
  }
  return writeRefusal(error) ?? t('settings.profile.photoRetry');
}

export function ProfileSection() {
  const t = useT();
  const { toast } = useToast();
  const { profile, updateProfile, editable, uploadPhoto } = useDoctorProfile();
  const [saving, setSaving] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  /*
   * The live photo is its own upload, not a form field: the server takes the
   * bytes on `PUT /me/profile/photo` and answers with the saved profile. A
   * success is announced only once the server has answered; the photo it
   * stored may still not be displayable (it serves a storage key, §32), and
   * the toast says so rather than implying the avatar changed.
   */
  const savePhoto = async (dataUrl: string | null) => {
    if (uploadPhoto === null || dataUrl === null) return;
    setUploadingPhoto(true);
    try {
      const saved = await uploadPhoto(dataUrlToBlob(dataUrl));
      toast(
        saved.photo === null
          ? {
              variant: 'success',
              title: t('settings.profile.photoSaved'),
              description: t('settings.profile.photoNotShown'),
            }
          : { variant: 'success', title: t('settings.profile.photoSaved') },
      );
    } catch (error) {
      toast({
        variant: 'error',
        title: t('settings.profile.photoNotSaved'),
        description: photoFailure(t, error),
      });
    } finally {
      setUploadingPhoto(false);
    }
  };
  const recordUpdate = useRecordProfileUpdateMutation();
  const completion = selectProfileCompletion(profile);

  const {
    register,
    control,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isDirty },
  } = useForm<ProfileFormValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: toFormValues(profile),
  });

  // A schema message is a key; `count` fills the "too long" one.
  const errorOf = (field: keyof ProfileFormValues): string | undefined =>
    translateIfKey(
      t,
      errors[field]?.message,
      field in FIELD_MAX_LENGTH
        ? { count: FIELD_MAX_LENGTH[field as keyof typeof FIELD_MAX_LENGTH] }
        : undefined,
    );

  // Re-sync the form to the profile whenever it changes (i.e. after a save).
  // Doing this in an effect clears the dirty state reliably even under
  // StrictMode; guarded so it never clobbers an in-progress edit.
  const savedKey = JSON.stringify(profile);
  const lastSavedKey = useRef(savedKey);
  useEffect(() => {
    if (lastSavedKey.current !== savedKey) {
      lastSavedKey.current = savedKey;
      reset(toFormValues(profile));
    }
  }, [savedKey, profile, reset]);

  const onSubmit = handleSubmit((values) => {
    const next: DoctorProfile = {
      ...profile,
      ...values,
      title: values.title ?? '',
      employeeId: values.employeeId ?? '',
      department: values.department ?? '',
      hospital: values.hospital ?? '',
      biography: values.biography ?? '',
      linkedinUrl: values.linkedinUrl ?? '',
      websiteUrl: values.websiteUrl ?? '',
      emergencyContactName: values.emergencyContactName ?? '',
      emergencyContactPhone: values.emergencyContactPhone ?? '',
      officeLocation: values.officeLocation ?? '',
      officeHours: values.officeHours ?? '',
    };
    // Single source of truth — every surface updates once the save lands.
    setSaving(true);
    updateProfile(next).then(
      () => {
        setSaving(false);
        recordUpdate.mutate();
        toast({
          variant: 'success',
          title: t('settings.profile.saved'),
          description: t('settings.profile.savedBody'),
        });
      },
      (error: unknown) => {
        setSaving(false);
        toast({
          variant: 'error',
          title: t('settings.profile.notSaved'),
          description: saveFailure(t, error),
        });
      },
    );
  });

  return (
    <form onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-5" noValidate>
      {/* Two thirds and one third from lg. A flex row, because it can also
          stack when large text leaves either side too little room. */}
      <div className="flex flex-col gap-5 lg:flex-row lg:flex-wrap lg:items-start">
        <div className="lg:min-w-[min(100%,18rem)] lg:grow lg:basis-[calc(66.666%-0.4167rem)]">
          <SettingsCard
            title={t('settings.profile.professional')}
            description={t('settings.profile.professionalBody')}
            icon={UserRound}
          >
            <div className="flex flex-col gap-5">
              {uploadPhoto !== null ? (
                <ProfilePhotoField
                  name={watch('fullName')}
                  roleRing="doctor"
                  value={profile.photo}
                  removable={false}
                  busy={uploadingPhoto}
                  onChange={(dataUrl) => void savePhoto(dataUrl)}
                  onError={(message) =>
                    toast({
                      variant: 'error',
                      title: t('settings.profile.photoNotAdded'),
                      description: message,
                    })
                  }
                />
              ) : editable.has('photo') ? (
                <Controller
                  control={control}
                  name="photo"
                  render={({ field }) => (
                    <ProfilePhotoField
                      name={watch('fullName')}
                      roleRing="doctor"
                      value={field.value}
                      onChange={field.onChange}
                      onError={(message) =>
                        toast({
                          variant: 'error',
                          title: t('settings.profile.photoNotAdded'),
                          description: message,
                        })
                      }
                    />
                  )}
                />
              ) : null}

              <Grid columns={{ base: 1, md: 2 }} gap={4}>
                <Input
                  label={t('admin.staff.field.name')}
                  required
                  error={errorOf('fullName')}
                  {...register('fullName')}
                />
                <Input
                  label={t('settings.profile.field.title')}
                  placeholder="MD, FACP"
                  error={errorOf('title')}
                  {...register('title')}
                />
                <Input
                  label={t('signup.specialty')}
                  required
                  error={errorOf('specialty')}
                  {...register('specialty')}
                />
                <Input
                  label={t('settings.profile.field.experience')}
                  type="number"
                  min={0}
                  required
                  error={errorOf('yearsOfExperience')}
                  {...register('yearsOfExperience', { valueAsNumber: true })}
                />
                <Input
                  label={t('settings.profile.field.license')}
                  required
                  error={errorOf('licenseNumber')}
                  {...register('licenseNumber')}
                />
                {editable.has('employeeId') ? (
                  <Input
                    label={t('settings.profile.field.employeeId')}
                    error={errorOf('employeeId')}
                    {...register('employeeId')}
                  />
                ) : null}
                <Input
                  label={t('appointments.column.department')}
                  error={errorOf('department')}
                  readOnly={!editable.has('department')}
                  helperText={
                    editable.has('department') ? undefined : t('settings.profile.departmentLocked')
                  }
                  {...register('department')}
                />
                {editable.has('hospital') ? (
                  <Input
                    label={t('appointmentDetail.hospital')}
                    leadingIcon={Building2}
                    error={errorOf('hospital')}
                    {...register('hospital')}
                  />
                ) : null}
              </Grid>

              <Controller
                control={control}
                name="languages"
                render={({ field }) => (
                  <TagListField
                    label={t('settings.profile.field.languages')}
                    placeholder={t('settings.profile.addLanguage')}
                    value={field.value}
                    onChange={field.onChange}
                    error={errorOf('languages')}
                  />
                )}
              />

              <Textarea
                label={t('settings.profile.field.biography')}
                rows={4}
                maxLength={600}
                showCount
                enforceMaxLength={false}
                helperText={t('settings.profile.biographyHint')}
                error={errorOf('biography')}
                {...register('biography')}
              />
            </div>
          </SettingsCard>
        </div>

        <div className="lg:min-w-[min(100%,12rem)] lg:grow lg:basis-[calc(33.333%-0.8334rem)]">
          <ProfileCompletionWidget completion={completion} />
        </div>
      </div>

      <SettingsCard
        title={t('settings.profile.credentials')}
        description={t('settings.profile.credentialsBody')}
        icon={GraduationCap}
      >
        <div className="flex flex-col gap-5">
          <Controller
            control={control}
            name="education"
            render={({ field }) => (
              <TagListField
                label={t('settings.profile.education')}
                placeholder={t('settings.profile.educationExample')}
                wide
                value={field.value}
                onChange={field.onChange}
                error={errorOf('education')}
              />
            )}
          />
          <Controller
            control={control}
            name="certifications"
            render={({ field }) => (
              <TagListField
                label={t('settings.profile.certifications')}
                placeholder={t('settings.profile.certificationsExample')}
                wide
                value={field.value}
                onChange={field.onChange}
                error={errorOf('certifications')}
              />
            )}
          />
          <Controller
            control={control}
            name="skills"
            render={({ field }) => (
              <TagListField
                label={t('settings.profile.skills')}
                placeholder={t('settings.profile.addSkill')}
                value={field.value}
                onChange={field.onChange}
                error={errorOf('skills')}
              />
            )}
          />
        </div>
      </SettingsCard>

      <SettingsCard
        title={t('settings.profile.contact')}
        description={t('settings.profile.contactBody')}
        icon={Mail}
      >
        <Grid columns={{ base: 1, md: 2 }} gap={4}>
          <Input
            label={t('admin.staff.field.email')}
            type="email"
            leadingIcon={Mail}
            required
            error={errorOf('contactEmail')}
            {...register('contactEmail')}
          />
          <Input
            label={t('admin.staff.field.phone')}
            leadingIcon={Phone}
            required
            error={errorOf('contactPhone')}
            {...register('contactPhone')}
          />
          <Input
            label={t('settings.profile.officeLocation')}
            error={errorOf('officeLocation')}
            {...register('officeLocation')}
          />
          <Input
            label={t('settings.profile.officeHours')}
            placeholder={t('settings.profile.officeHoursExample')}
            error={errorOf('officeHours')}
            {...register('officeHours')}
          />
          {editable.has('emergencyContactName') ? (
            <Input
              label={t('settings.profile.emergencyName')}
              error={errorOf('emergencyContactName')}
              {...register('emergencyContactName')}
            />
          ) : null}
          {editable.has('emergencyContactPhone') ? (
            <Input
              label={t('settings.profile.emergencyPhone')}
              leadingIcon={Phone}
              error={errorOf('emergencyContactPhone')}
              {...register('emergencyContactPhone')}
            />
          ) : null}
        </Grid>
      </SettingsCard>

      <SettingsCard
        title={t('settings.profile.links')}
        description={t('settings.profile.linksBody')}
        icon={Link2}
      >
        <Grid columns={{ base: 1, md: 2 }} gap={4}>
          <Input
            label="LinkedIn"
            type="url"
            placeholder="https://linkedin.com/in/…"
            leadingIcon={Link2}
            error={errorOf('linkedinUrl')}
            {...register('linkedinUrl')}
          />
          <Input
            label={t('settings.profile.website')}
            type="url"
            placeholder="https://…"
            leadingIcon={Link2}
            error={errorOf('websiteUrl')}
            {...register('websiteUrl')}
          />
        </Grid>
      </SettingsCard>

      <StickySaveBar
        visible={isDirty}
        saving={saving || recordUpdate.isPending}
        onSave={() => void onSubmit()}
        onCancel={() => reset()}
      />
    </form>
  );
}
