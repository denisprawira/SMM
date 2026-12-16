import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { ChevronRight, CircleCheck, ExternalLink, Loader2, Search, Trash2, TriangleAlert, Upload } from 'lucide-react'
import { Fragment, useRef, useState, type DragEvent } from 'react'
import { toast } from 'sonner'
import { GoogleDriveLogo } from '@/components/brand'
import { EmptyState } from '@/components/empty-state'
import { PlatformLogo } from '@/components/platform-logo'
import { SearchInput } from '@/components/search-input'
import { Thumbnail } from '@/components/thumbnail'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { PLATFORM_LABEL } from '@/lib/types'
import { cn } from '@/lib/utils'
import { accountsQueryOptions, driveFilesQueryOptions, driveStateQueryOptions, useDeleteLocalMedia, useUploadLocalMedia, type DriveFile } from '../api'
import { StepBody } from '../components/step-body'
import { MAX_IMAGES, toggleMedia, useDraft } from '../draft-store'
import { compatNote, isCarousel, PLATFORM_ORDER, selectedMedia, type MediaType } from '../model'

const route = getRouteApi('/create/media')

const TYPE_OPTIONS: { value: MediaType; label: string }[] = [
  { value: 'videos', label: 'Videos' },
  { value: 'images', label: 'Images' },
  { value: 'all', label: 'All files' },
]

export function MediaStep() {
  const { type = 'videos', q = '' } = route.useSearch()
  const navigate = route.useNavigate()
  const draft = useDraft()
  const { data: files } = useSuspenseQuery(driveFilesQueryOptions)
  const { data: drive } = useQuery(driveStateQueryOptions)
  const upload = useUploadLocalMedia()
  const removeLocal = useDeleteLocalMedia()
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)

  const query = q.trim().toLowerCase()
  const visible = files.filter((f) => (type === 'all' || (type === 'videos' ? f.kind === 'video' : f.kind === 'image')) && (!query || f.name.toLowerCase().includes(query)))
  const media = selectedMedia(draft, files)
  const folderSegments = drive?.connected && drive.folder.path ? drive.folder.path.split(' / ').filter(Boolean) : []

  const setSearch = (next: { type?: MediaType; q?: string }) =>
    navigate({
      search: (prev) => {
        const t = next.type ?? prev.type ?? 'videos'
        const text = next.q ?? prev.q ?? ''
        return { type: t === 'videos' ? undefined : t, q: text.trim() ? text : undefined }
      },
      replace: true,
    })

  const onToggle = (file: DriveFile) => {
    if (!toggleMedia(file, files)) toast.info(`Up to ${MAX_IMAGES} images`, { description: 'A carousel holds at most 10 images. Deselect one to add another.' })
  }

  const handleFiles = async (fileList: FileList | null) => {
    const picked = Array.from(fileList ?? []).filter((f) => f.type.startsWith('video/') || f.type.startsWith('image/'))
    if (picked.length === 0) {
      if (fileList && fileList.length > 0) toast.error('Unsupported file', { description: 'Choose a video or image file.' })
      return
    }
    const uploaded = await upload.mutateAsync(picked).catch(() => null)
    if (!uploaded || uploaded.length === 0) return

    const hasImage = uploaded.some((u) => u.kind === 'image')
    const hasVideo = uploaded.some((u) => u.kind === 'video')
    if (type === 'videos' && !hasVideo && hasImage) setSearch({ type: 'images' })
    else if (type === 'images' && !hasImage && hasVideo) setSearch({ type: 'videos' })

    const nextPool = [...uploaded, ...files]
    const firstVideo = uploaded.find((u) => u.kind === 'video')
    if (firstVideo) {
      if (!draft.mediaIds.includes(firstVideo.id)) toggleMedia(firstVideo, nextPool)
    } else {
      for (const img of uploaded) {
        if (!draft.mediaIds.includes(img.id) && !toggleMedia(img, nextPool)) break
      }
    }
  }

  const onDeleteLocal = (file: DriveFile) => {
    if (draft.mediaIds.includes(file.id)) toggleMedia(file, files)
    removeLocal.mutate(file.id)
  }

  const onDragOver = (e: DragEvent) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault()
      setDragging(true)
    }
  }

  const onDragLeave = (e: DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDragging(false)
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    void handleFiles(e.dataTransfer.files)
  }

  return (
    <StepBody
      title="Select media"
      description="Upload from your device or pick from Google Drive. Pick a video or up to 10 images."
      actions={
        <div className="flex w-full flex-wrap items-center gap-2">
          {folderSegments.length > 0 && (
            <nav aria-label="Drive folder" className="flex h-9 min-w-0 items-center gap-1 rounded-lg border bg-background px-3">
              <GoogleDriveLogo size={16} />
              {folderSegments.map((seg, i) => (
                <Fragment key={`${seg}-${i}`}>
                  {i > 0 && <ChevronRight aria-hidden className="size-3.5 shrink-0 text-tertiary" />}
                  <span
                    aria-current={i === folderSegments.length - 1 ? 'page' : undefined}
                    className={cn('text-body-sm whitespace-nowrap', i === folderSegments.length - 1 ? 'font-medium text-foreground' : 'text-muted-foreground')}
                  >
                    {seg}
                  </span>
                </Fragment>
              ))}
            </nav>
          )}
          <SearchInput placeholder="Search media…" aria-label="Search media" value={q} onChange={(e) => setSearch({ q: e.target.value })} containerClassName="w-full sm:w-[220px]" />
          <Select value={type} onValueChange={(v) => setSearch({ type: v as MediaType })}>
            <SelectTrigger aria-label="File type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {TYPE_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="hidden flex-1 lg:block" />
          <input
            ref={inputRef}
            type="file"
            accept="video/*,image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              void handleFiles(e.target.files)
              e.target.value = ''
            }}
          />
          {drive?.connected && (
            <Button asChild variant="ghost" size="sm">
              <a href="https://drive.google.com/drive/my-drive" target="_blank" rel="noreferrer">
                <ExternalLink />
                Browse all of Drive
              </a>
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={upload.isPending} onClick={() => inputRef.current?.click()}>
            {upload.isPending ? <Loader2 className="animate-spin" /> : <Upload />}
            {upload.isPending ? 'Uploading…' : 'Upload from device'}
          </Button>
        </div>
      }
    >
      <div
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={cn('rounded-xl transition-colors', dragging && 'ring-2 ring-primary ring-offset-2')}
      >
        {visible.length === 0 ? (
          <EmptyState
            icon={query ? Search : Upload}
            title={query ? `No files match “${q.trim()}”` : `No ${type === 'images' ? 'images' : type === 'videos' ? 'videos' : 'files'} yet`}
            description={query ? 'Try a different name or file type, or upload a file from your device.' : 'Upload a video or image from your device, or connect Google Drive.'}
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" disabled={upload.isPending} onClick={() => inputRef.current?.click()}>
                  <Upload />
                  Upload from device
                </Button>
                {(query || type !== 'all') && (
                  <Button variant="outline" size="sm" onClick={() => setSearch({ q: '', type: 'all' })}>
                    Show all files
                  </Button>
                )}
              </div>
            }
          />
        ) : (
          <div role="group" aria-label="Media files" className="grid grid-cols-2 gap-3 md:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] md:gap-3.5">
            {visible.map((file) => (
              <FileCard
                key={file.id}
                file={file}
                selected={draft.mediaIds.includes(file.id)}
                onToggle={() => onToggle(file)}
                onDelete={file.source === 'local' ? () => onDeleteLocal(file) : undefined}
              />
            ))}
          </div>
        )}
      </div>

      {media.length > 0 && <CompatibilityCard media={media} />}
    </StepBody>
  )
}

function FileCard({ file, selected, onToggle, onDelete }: { file: DriveFile; selected: boolean; onToggle: () => void; onDelete?: () => void }) {
  return (
    <label
      className={cn(
        'group relative flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-[10px] border bg-card transition-[border-color,box-shadow] hover:border-strong has-[button:focus-visible]:ring-[3px] has-[button:focus-visible]:ring-ring/20',
        selected && 'border-primary ring-1 ring-primary hover:border-primary',
      )}
    >
      <span className="relative block">
        <Thumbnail tone={file.tone} kind={file.kind} src={file.thumbnailUrl} duration={file.duration} ratio={196 / 122} className="aspect-[196/122] h-auto w-full rounded-none" />
        <Checkbox checked={selected} onCheckedChange={onToggle} aria-label={`Select ${file.name}`} className="absolute top-2 left-2 focus-visible:ring-0" />
        {file.source === 'local' && (
          <Badge className="pointer-events-none absolute top-2 right-2 bg-black/62 text-[10px] text-white backdrop-blur-xs">
            Device
          </Badge>
        )}
      </span>
      <span className="flex min-w-0 items-center gap-1 px-2.5 pt-2 pb-2.5">
        <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
          <span className="truncate text-caption font-medium text-foreground" title={file.name}>
            {file.name}
          </span>
          {file.warning ? (
            <span className="flex min-w-0 items-center gap-1 text-caption text-warning-text">
              <TriangleAlert aria-hidden className="size-3 shrink-0 text-warning" />
              <span className="truncate">{file.warning}</span>
            </span>
          ) : (
            <span className="truncate text-caption text-tertiary">{file.kind === 'video' ? `${file.format} · ${file.duration ?? '0:00'}` : `${file.format} · ${file.resolution}`}</span>
          )}
        </span>
        {onDelete && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Delete ${file.name}`}
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onDelete()
            }}
            className="size-7 shrink-0 text-tertiary opacity-0 transition-opacity group-hover:opacity-100 hover:text-destructive focus-visible:opacity-100"
          >
            <Trash2 className="size-3.5" />
          </Button>
        )}
      </span>
    </label>
  )
}

function CompatibilityCard({ media }: { media: DriveFile[] }) {
  const { data: accounts } = useSuspenseQuery(accountsQueryOptions)
  const connected = PLATFORM_ORDER.filter((p) => accounts.some((a) => a.platform === p && a.status === 'connected'))
  const notes = connected.map((platform) => ({ platform, ...compatNote(platform, media) }))
  const blocked = notes.filter((n) => !n.ok).map((n) => PLATFORM_LABEL[n.platform])
  const name = isCarousel(media) ? (media.length === 1 ? 'This image' : `These ${media.length} images`) : media[0].name
  const allOk = blocked.length === 0

  return (
    <section aria-label="Platform compatibility" className="flex w-full flex-col gap-2.5 rounded-xl border bg-card p-4 shadow-xs">
      <p className="flex items-start gap-2 text-body-sm font-medium text-foreground">
        {allOk ? <CircleCheck aria-hidden className="mt-px size-4 shrink-0 text-success" /> : <TriangleAlert aria-hidden className="mt-px size-4 shrink-0 text-warning" />}
        <span>
          {allOk
            ? `${name} ${isCarousel(media) && media.length > 1 ? 'work' : 'works'} on every platform you’ve connected`
            : `${name} can’t publish to ${blocked.join(' or ')} — those accounts are unavailable in the next step`}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {notes.map((n) => (
          <span key={n.platform} className="flex items-center gap-1.5">
            <PlatformLogo platform={n.platform} size={16} className={n.ok ? undefined : 'opacity-50'} />
            <span className={cn('text-caption whitespace-nowrap', n.ok ? 'text-muted-foreground' : 'text-warning-text')}>{n.text}</span>
          </span>
        ))}
      </div>
    </section>
  )
}
