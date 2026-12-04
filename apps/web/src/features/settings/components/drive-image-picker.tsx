import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { GoogleDriveLogo } from '@/components/brand'
import { Thumbnail } from '@/components/thumbnail'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { driveImagesQueryOptions, type DriveImage } from '@/features/drive/api'
import { useSession } from '@/features/session/api'

type DriveImagePickerProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  value: DriveImage | null
  onSelect: (image: DriveImage) => void
}

/** Logo / photo candidates from the connected Drive (`GET /api/drive/images`); none while Drive is disconnected. */
function useDriveImages() {
  const connected = useSession().drive.connected
  const { data } = useQuery({ ...driveImagesQueryOptions, enabled: connected })
  // A disabled query keeps its last data: never offer images of a Drive that was disconnected since.
  return { connected, data: connected ? data : undefined }
}

/** Pick an image file from the connected Drive (used for the workspace logo and profile photo). */
export function DriveImagePicker({ open, onOpenChange, title, value, onSelect }: DriveImagePickerProps) {
  // Mounted with its card (closed), so the images are fetched before the picker first opens.
  useDriveImages()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[540px]">
        {open && (
          <PickerBody
            title={title}
            value={value}
            onCancel={() => onOpenChange(false)}
            onSelect={(img) => {
              onSelect(img)
              onOpenChange(false)
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function PickerBody({ title, value, onCancel, onSelect }: { title: string; value: DriveImage | null; onCancel: () => void; onSelect: (image: DriveImage) => void }) {
  const session = useSession()
  const { connected, data } = useDriveImages()
  const images = data?.images ?? []
  const [selected, setSelected] = useState(value?.id ?? '')
  const image = images.find((i) => i.id === selected)

  return (
    <>
      <DialogHeader className="pr-14">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>Images from your Drive. Relay shows the file from Drive and never keeps a copy.</DialogDescription>
      </DialogHeader>
      <div className="flex items-center gap-2 px-6 pt-4">
        <GoogleDriveLogo size={16} />
        <span className="truncate text-caption text-muted-foreground">
          {session.drive.email}
          {data && ` · ${data.path}`}
        </span>
      </div>
      {/* Not in Figma: the mock always had images. Disconnected Drive (no query) or an empty brand folder. */}
      {!connected ? (
        <p className="px-6 pt-3 text-body-sm text-muted-foreground">Connect Google Drive to pick an image.</p>
      ) : (
        data?.images.length === 0 && <p className="px-6 pt-3 text-body-sm text-muted-foreground">No images in this Drive folder yet.</p>
      )}
      <RadioGroup value={selected} onValueChange={setSelected} aria-label="Drive images" className="grid grid-cols-2 gap-3 px-6 pt-3 sm:grid-cols-3">
        {images.map((img) => (
          <label
            key={img.id}
            htmlFor={`drive-image-${img.id}`}
            className="flex min-w-0 cursor-pointer flex-col gap-2 rounded-xl border p-2 transition-colors hover:border-strong has-data-[state=checked]:border-primary has-data-[state=checked]:ring-[3px] has-data-[state=checked]:ring-ring/20"
          >
            <Thumbnail tone={img.tone} kind="image" ratio={1} className="aspect-square h-auto w-full rounded-lg" />
            <span className="flex min-w-0 items-center gap-2">
              <RadioGroupItem id={`drive-image-${img.id}`} value={img.id} />
              <span className="truncate text-caption font-medium text-foreground">{img.name}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" disabled={!image} onClick={() => image && onSelect(image)}>
          Use image
        </Button>
      </DialogFooter>
    </>
  )
}
