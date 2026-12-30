import os
import requests
import re
from urllib.parse import unquote
from pyairtable import Api
from dotenv import load_dotenv
import time
from typing import Union
from PIL import Image, ImageOps
import io
import hashlib
import argparse
import math

# --- Configuration ---
load_dotenv(dotenv_path='.env.local')
AIRTABLE_API_KEY = os.getenv("AIRTABLE_API_KEY")
AIRTABLE_BASE_ID = os.getenv("AIRTABLE_BASE_ID")
AIRTABLE_TABLE_NAME = "Innovations" # Make sure this matches your table name
IMAGE_URL_FIELD = "Image URL"       # The field containing the image URL (any site)
CREDITS_FIELD = "Image credits"     # The field to store the text credits
CREDITS_URL_FIELD = "Image credits URL" # The field to store the credit source URL
LOCAL_IMAGE_FIELD = "Local image"   # New field to store the local image path
CROP_FIELD = "Image crop"           # Optional "x,y,w,h" percentage crop of the source image

# Wikimedia API constants
WIKIMEDIA_API_URL = "https://commons.wikimedia.org/w/api.php"
FETCH_TIMEOUT = 10 # seconds
REQUEST_DELAY = 0.5 # seconds between API calls to be polite

# Image processing constants
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
IMAGES_DIR = os.path.join(REPO_ROOT, 'public', 'tech-images')
# Full-size originals for images that don't come from a URL (diagrams we made, photos
# we took...). Each file is named after its record, e.g. neocognitron.png for
# "Neocognitron", and gets processed into IMAGES_DIR like a downloaded image.
MANUAL_IMAGES_DIR = os.path.join(REPO_ROOT, 'manual-images')
MANUAL_IMAGE_EXTENSIONS = {'.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.tif', '.tiff'}
DISPLAY_WIDTH = 160  # Display width
DISPLAY_HEIGHT = 80  # Display height
MIN_WIDTH = DISPLAY_WIDTH * 2  # Source width (2x for retina)
MIN_HEIGHT = DISPLAY_HEIGHT * 2  # Source height (2x for retina)
IMAGE_QUALITY = 85  # High quality for better results

# Wikimedia only serves hotlinked thumbnails at these widths and 400s on anything else
# https://www.mediawiki.org/wiki/Common_thumbnail_sizes
ALLOWED_THUMB_WIDTHS = [20, 40, 60, 120, 250, 330, 500, 960, 1280, 1920, 3840]
# Formats Pillow can open straight from the original upload, so we skip the thumbnail
DIRECT_DOWNLOAD_EXTENSIONS = {'jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp'}
# thumb.wikimedia.org serves rendered thumbnails but 301s any other path to the
# Commons main page, so originals are unreachable there. Commons description pages
# now hand out this host when you copy an image URL, and upload.wikimedia.org serves
# the same thumbnails plus the originals, so we rewrite onto it before downloading.
THUMB_HOST_RE = re.compile(r'^(?P<scheme>https?://)thumb\.wikimedia\.org/')
# e.g. /commons/thumb/c/cc/Name.jpg/2880px-Name.jpg
#      /commons/thumb/a/ab/Name.tif/lossy-page1-1600px-Name.tif.jpg
THUMB_URL_RE = re.compile(
    r'/thumb/(?P<dir>[0-9a-f]/[0-9a-f]{2})/(?P<name>[^/]+)/'
    r'(?P<prefix>(?:lossy-|lossless-)?(?:page\d+-)?)(?P<width>\d+)px-(?P<rest>[^/]+)$'
)

# Create a session with proper headers
session = requests.Session()
session.headers.update({
    'User-Agent': 'TechTree/1.0 (https://historicaltechtree.com; etienne@historicaltechtree.com) Python/3.x',
    'Accept': 'image/webp,image/*,*/*;q=0.8'
})

# Ensure images directory exists
os.makedirs(IMAGES_DIR, exist_ok=True)

# --- Helper Functions ---

def parse_crop(value) -> Union[tuple, None]:
    """Parses an 'x,y,w,h' crop string (percentages of the source image) into a tuple of floats.

    Returns None for empty or malformed values, so a bad entry never blocks the image.
    Use src/scripts/crop-picker.html to generate these values.
    """
    if not value:
        return None
    try:
        parts = [float(p.strip().rstrip('%')) for p in str(value).split(',')]
    except ValueError:
        print(f"    Ignoring malformed crop value: {value!r}")
        return None
    if len(parts) != 4:
        print(f"    Ignoring crop value with {len(parts)} components, expected 4: {value!r}")
        return None
    x, y, w, h = parts
    # Allow a hair of slop so a box dragged flush to the edge isn't rejected by rounding
    if w <= 0 or h <= 0 or x < 0 or y < 0 or x + w > 100.01 or y + h > 100.01:
        print(f"    Ignoring out-of-bounds crop value: {value!r}")
        return None
    return x, y, w, h

def escape_formula_string(value: str) -> str:
    """Escapes a value for use inside a single-quoted Airtable formula string."""
    return value.replace('\\', '\\\\').replace("'", "\\'")

def apply_crop(img, crop: tuple):
    """Crops img to the given (x, y, w, h) percentage box."""
    x, y, w, h = crop
    width, height = img.size
    left = int(round(width * x / 100))
    top = int(round(height * y / 100))
    right = min(width, left + max(1, int(round(width * w / 100))))
    bottom = min(height, top + max(1, int(round(height * h / 100))))
    cropped = img.crop((left, top, right, bottom))
    print(f"    Cropped to {cropped.size[0]}x{cropped.size[1]} from {width}x{height} ({x},{y},{w},{h})")
    if cropped.size[0] < MIN_WIDTH or cropped.size[1] < MIN_HEIGHT:
        print(f"    Warning: crop is smaller than {MIN_WIDTH}x{MIN_HEIGHT}, so it will be upscaled and may look soft")
    return cropped

def normalize_wikimedia_url(url: str, crop: Union[tuple, None] = None) -> str:
    """Rewrites a Wikimedia image URL into one Wikimedia will actually serve.

    URLs on thumb.wikimedia.org are moved to upload.wikimedia.org, which serves both
    thumbnails and originals.

    Wikimedia also rejects hotlinked thumbnails at arbitrary widths (see
    https://www.mediawiki.org/wiki/Common_thumbnail_sizes). For formats Pillow can
    open directly we ask for the original file, which is both allowed and the best
    source for cropping. For everything else (SVG, TIFF, PDF...) we keep the
    rendered thumbnail but snap its width up to a permitted size, large enough that
    the requested crop still has detail to spare.
    """
    rehosted = THUMB_HOST_RE.sub(r'\g<scheme>upload.wikimedia.org/', url)
    if rehosted != url:
        print(f"    Moved off thumb.wikimedia.org, which only serves thumbnails: {rehosted}")
        url = rehosted

    match = THUMB_URL_RE.search(url)
    if not match:
        return url

    name = match.group('name')
    extension = name.rsplit('.', 1)[-1].lower() if '.' in name else ''

    if extension in DIRECT_DOWNLOAD_EXTENSIONS:
        original = url[:match.start()] + f"/{match.group('dir')}/{name}"
        print(f"    Using original file instead of a thumbnail: {original}")
        return original

    requested = int(match.group('width'))
    # A crop only keeps part of the width, so ask for enough pixels that the kept
    # part still covers the display size
    if crop:
        requested = max(requested, int(math.ceil(MIN_WIDTH / (crop[2] / 100))))
    allowed = next((w for w in ALLOWED_THUMB_WIDTHS if w >= requested), ALLOWED_THUMB_WIDTHS[-1])
    if allowed == int(match.group('width')):
        return url

    rebuilt = (
        url[:match.start()] +
        f"/thumb/{match.group('dir')}/{name}/{match.group('prefix')}{allowed}px-{match.group('rest')}"
    )
    print(f"    Snapped thumbnail width {match.group('width')}px -> {allowed}px (Wikimedia only serves standard sizes)")
    return rebuilt

def fetch_image_bytes(url: str) -> bytes:
    """Fetches url and returns the body, raising unless it actually looks like a file.

    A 200 is not enough of a check on its own: Wikimedia answers paths it can't serve
    with a redirect to a wiki page, so the response is a successful HTML document.
    Rejecting that here lets the caller fall back to another URL instead of handing
    a web page to Pillow.
    """
    response = session.get(url, timeout=FETCH_TIMEOUT)
    response.raise_for_status()
    content_type = response.headers.get('Content-Type', '')
    if content_type.startswith('text/'):
        raise requests.exceptions.RequestException(
            f"expected an image but got {content_type} from {response.url}"
        )
    return response.content

def slugify(title: str) -> str:
    """The file name stem used for a record's image, e.g. 'SAT solver' -> 'sat-solver'."""
    return re.sub(r'[^a-z0-9]', '-', title.lower())

def download_and_optimize_image(url: str, title: str, rotation: int = 0, crop: Union[tuple, None] = None) -> Union[str, None]:
    """Downloads and optimizes an image, returns the local path."""
    try:
        # Always download and process the image, even if it exists
        # This ensures we get the latest version if the URL has changed
        download_url = normalize_wikimedia_url(url, crop) if 'wikimedia.org' in url else url
        print(f"    Downloading image from: {download_url}")

        # Download the image, falling back to the URL exactly as stored in Airtable
        try:
            content = fetch_image_bytes(download_url)
        except requests.exceptions.RequestException as e:
            if download_url == url:
                raise
            print(f"    Rewritten URL failed ({e}), retrying with the original URL")
            content = fetch_image_bytes(url)

        return optimize_and_save(content, title, rotation, crop)

    except Exception as e:
        print(f"    Error processing image: {e}")
        return None

def optimize_and_save(content: bytes, title: str, rotation: int = 0, crop: Union[tuple, None] = None) -> str:
    """Crops, rotates, resizes and saves image bytes as the record's webp. Returns the local path."""
    filename = f"{slugify(title)}.webp"
    local_path = os.path.join(IMAGES_DIR, filename)

    # Open and optimize the image
    img = Image.open(io.BytesIO(content))

    # Apply EXIF orientation if present
    img = ImageOps.exif_transpose(img)

    # Crop before rotating: crop values are expressed against the upright source image,
    # which is what the crop picker shows
    if crop:
        img = apply_crop(img, crop)

    # Apply manual rotation if specified
    if rotation:
        print(f"    Rotating image by {rotation} degrees")
        img = img.rotate(rotation, expand=True, resample=Image.Resampling.BICUBIC)
    
    # Convert to RGB if necessary (for PNG with transparency)
    if img.mode in ('RGBA', 'LA'):
        background = Image.new('RGB', img.size, (255, 255, 255))
        background.paste(img, mask=img.split()[-1])
        img = background
    elif img.mode != 'RGB':
        img = img.convert('RGB')

    # Calculate new size maintaining aspect ratio
    width, height = img.size
    print(f"    Original size: {width}x{height}")
    
    # Calculate scaling factors for both width and height
    width_scale = MIN_WIDTH / width
    height_scale = MIN_HEIGHT / height
    
    # Use the larger scale to ensure both minimum dimensions are met
    scale = max(width_scale, height_scale)
    
    # Calculate new dimensions
    new_width = int(width * scale)
    new_height = int(height * scale)
    
    # Resize image with high-quality settings
    img = img.resize((new_width, new_height), Image.Resampling.LANCZOS)
    
    # Apply subtle sharpening to enhance details
    from PIL import ImageEnhance
    enhancer = ImageEnhance.Sharpness(img)
    img = enhancer.enhance(1.2)  # Slight sharpening
    
    # Save as WebP with high quality
    img.save(local_path, 'WEBP', quality=IMAGE_QUALITY, method=6)  # method=6 for best compression

    print(f"    Optimized: {filename}")
    print(f"    New size: {new_width}x{new_height} (min: {MIN_WIDTH}x{MIN_HEIGHT}, display: {DISPLAY_WIDTH}x{DISPLAY_HEIGHT})")
    return f"/tech-images/{filename}"

def extract_filename_from_url(url: str) -> Union[str, None]:
    """Extracts the filename from various URL formats."""
    if not url:
        return None
    try:
        # Decode URL encoding first
        decoded_url = unquote(url)

        if 'wikimedia.org' in url:
            # Match common patterns like /commons/a/ab/Filename.jpg or /commons/thumb/a/ab/Filename.jpg/120px-Filename.jpg
            # Also handles TIFF/multi-page thumbnails like /Filename.tif/lossy-page1-1600px-Filename.tif.jpg
            match = re.search(r'\/([^\/]+?)(?:\/(?:(?:lossy|lossless)-page\d+-)?\d+px-[^\/]+)?$', decoded_url)
            if match:
                filename = match.group(1)
                # Remove any query parameters (e.g., ?timestamp=...)
                filename = filename.split('?')[0]
                # Sometimes the filename itself is duplicated in thumb URLs, remove the size prefix if present
                filename = re.sub(r'^\d+px-', '', filename)
                return filename
        elif 'patentimages.storage.googleapis.com' in url:
            # For patent images, use the last part of the URL as the filename
            match = re.search(r'\/([^\/]+)$', decoded_url)
            if match:
                return match.group(1)
    except Exception as e:
        print(f"    Error parsing filename from URL {url}: {e}")
    return None

def get_wikimedia_credits(filename: str) -> Union[dict, None]:
    """Fetches image credits from Wikimedia Commons API."""
    params = {
        "action": "query",
        "prop": "imageinfo",
        "iiprop": "extmetadata",
        "format": "json",
        "titles": f"File:{filename}",
        "origin": "*" # Required for CORS
    }
    try:
        response = session.get(WIKIMEDIA_API_URL, params=params, timeout=FETCH_TIMEOUT)
        response.raise_for_status()
        data = response.json()

        pages = data.get("query", {}).get("pages", {})
        if not pages:
            print(f"    No pages found for File:{filename}")
            return None

        page_id = list(pages.keys())[0]
        if page_id == "-1": # File does not exist
             print(f"    File:{filename} does not exist on Commons.")
             return None

        page_data = pages[page_id]
        imageinfo = page_data.get("imageinfo", [{}])[0]
        metadata = imageinfo.get("extmetadata", {})

        if not metadata:
             print(f"    No extmetadata found for File:{filename}")
             return None # No metadata found

        # Extract metadata fields
        image_title = metadata.get("ImageDescription", {}).get("value")
        artist = metadata.get("Artist", {}).get("value")
        license_short = metadata.get("LicenseShortName", {}).get("value")
        license_long = metadata.get("License", {}).get("value") # Fallback
        description_url = metadata.get("DescriptionUrl", {}).get("value")
        date_original = metadata.get("DateTimeOriginal", {}).get("value")

        # Clean up artist field (sometimes contains HTML)
        if artist:
            artist = re.sub('<[^<]+?>', '', artist).strip()

        # Clean up image title (sometimes contains HTML)
        if image_title:
            image_title = re.sub('<[^<]+?>', '', image_title).strip()
        else:
            # Fallback to filename if no description
            image_title = filename.replace('_', ' ')

        # Extract year from date_original if available
        year_created = None
        if date_original:
            # Search for a 4-digit year
            year_match = re.search(r'\b(\d{4})\b', date_original)
            if year_match:
                year_created = year_match.group(1)

        # Prefer short license name, fallback to long name or None
        license = license_short if license_short else license_long

        # Construct the desired credits string
        credits_parts = []
        if image_title:
            credits_parts.append(f'"{image_title}"') # Add quotes around title
        if artist:
            credits_parts.append(f"by {artist}")
        if year_created:
            credits_parts.append(f"{year_created}")
        if license:
            credits_parts.append(f"licensed under {license}")

        # Add the static part
        if credits_parts: # Only add 'via...' if there are other credits
            credits_parts.append("via Wikimedia Commons")
            credits_text = ", ".join(credits_parts)
        else:
            credits_text = None # No meaningful credits found

        # Construct the Wikimedia Commons file page URL
        commons_url = f"https://commons.wikimedia.org/wiki/File:{filename}"

        return {
            "credits": credits_text,
            "url": commons_url # Always return the constructed Commons URL
        }

    except requests.exceptions.RequestException as e:
        print(f"    Error fetching credits for File:{filename}: {e}")
        return None
    except Exception as e:
        print(f"    Error processing credits for File:{filename}: {e}")
        return None

def has_automatic_credits(url: str) -> bool:
    """Whether url is from a site get_image_credits() knows how to credit."""
    return 'wikimedia.org' in url or 'patentimages.storage.googleapis.com' in url

def get_image_credits(filename: str, url: str) -> Union[dict, None]:
    """Fetches image credits based on the source."""
    if 'wikimedia.org' in url:
        return get_wikimedia_credits(filename)
    elif 'patentimages.storage.googleapis.com' in url:
        # For patent images, return a standard credit
        return {
            "credits": f'Patent drawing from Google Patents',
            "url": url  # Use the original URL as the credits URL
        }
    return None

def find_manual_images() -> dict:
    """Maps each slug to its original in MANUAL_IMAGES_DIR, e.g. 'neocognitron' -> '.../neocognitron.png'."""
    sources = {}
    if not os.path.isdir(MANUAL_IMAGES_DIR):
        return sources
    for name in sorted(os.listdir(MANUAL_IMAGES_DIR)):
        stem, ext = os.path.splitext(name)
        if ext.lower() not in MANUAL_IMAGE_EXTENSIONS:
            continue
        if stem in sources:
            print(f"  Warning: several manual images for '{stem}', using {os.path.basename(sources[stem])} and ignoring {name}")
            continue
        sources[stem] = os.path.join(MANUAL_IMAGES_DIR, name)
    return sources

def process_manual_images(table, args, sources: dict) -> tuple:
    """Processes the originals in MANUAL_IMAGES_DIR into IMAGES_DIR and points each
    record's Local image at the result. Returns (updated_count, errors).

    --new only reprocesses originals that are newer than their output (or have none),
    --all reprocesses every one, --cropped and --only narrow it down like they do for
    URL images. The Local image field is filled in whenever it doesn't match.
    """
    if not sources or args.credits_only:
        return 0, []

    print(f"\n--- Manual images ({len(sources)} in {os.path.relpath(MANUAL_IMAGES_DIR, REPO_ROOT)}/) ---")
    fields = ["Name", LOCAL_IMAGE_FIELD, "Image rotation", CROP_FIELD, IMAGE_URL_FIELD]
    # Fetch only the records these files are named after, computing slugify() in the
    # formula, rather than paging through the whole table on every run
    slug_formula = "REGEX_REPLACE(LOWER({Name}), '[^a-z0-9]', '-')"
    matches = ", ".join(f"{slug_formula} = '{escape_formula_string(slug)}'" for slug in sources)
    records_by_slug = {}
    for record in table.all(fields=fields, formula=f"OR({matches})"):
        name = record.get('fields', {}).get('Name')
        if name:
            records_by_slug.setdefault(slugify(name), record)

    updates = []
    errors = []
    processed = 0
    for slug, source_path in sources.items():
        source_name = os.path.basename(source_path)
        record = records_by_slug.get(slug)
        if not record:
            print(f"  {source_name}: no record whose name gives the file name '{slug}'")
            errors.append({"title": source_name, "record_id": "-", "url": source_path})
            continue

        record_fields = record.get('fields', {})
        title = record_fields.get('Name', '')
        crop = parse_crop(record_fields.get(CROP_FIELD))
        expected_path = f"/tech-images/{slug}.webp"
        output_path = os.path.join(IMAGES_DIR, f"{slug}.webp")

        if args.only:
            wanted = title in args.only
        elif args.cropped:
            wanted = crop is not None
        elif args.all:
            wanted = True
        else:  # --new
            wanted = (not os.path.exists(output_path)
                      or os.path.getmtime(output_path) < os.path.getmtime(source_path))

        if record_fields.get(IMAGE_URL_FIELD):
            print(f"  {title}: has an Image URL too, the manual image takes precedence")

        if wanted:
            print(f"  {title}: processing {source_name}")
            processed += 1
            try:
                with open(source_path, 'rb') as f:
                    optimize_and_save(f.read(), title, record_fields.get('Image rotation', 0), crop)
            except Exception as e:
                print(f"    Error processing image: {e}")
                errors.append({"title": title, "record_id": record['id'], "url": source_path})
                continue

        if record_fields.get(LOCAL_IMAGE_FIELD) != expected_path:
            print(f"    -> Local image: {expected_path}")
            updates.append({"id": record['id'], "fields": {LOCAL_IMAGE_FIELD: expected_path}})

    if updates:
        table.batch_update(updates)
        print(f"--- Set Local image on {len(updates)} record(s) ---")
    elif not processed and not errors:
        print("  All up to date, nothing to process.")
    return len(updates), errors

# --- Main Script ---

def main():
    # Set up argument parser
    parser = argparse.ArgumentParser(description='Update images from Airtable records.')
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--all', action='store_true', help='Update all images, including those that already have a local image')
    group.add_argument('--new', action='store_true', help='Update only records that have no local image')
    group.add_argument('--cropped', action='store_true', help=f"Update only records that have an '{CROP_FIELD}' value")
    group.add_argument('--only', action='append', metavar='NAME', help='Update only the named record. Repeat for several names.')
    parser.add_argument('--credits-only', action='store_true', help='Only update credits, skip image downloads')
    
    args = parser.parse_args()

    if not AIRTABLE_API_KEY or not AIRTABLE_BASE_ID:
        print("Error: AIRTABLE_API_KEY and AIRTABLE_BASE_ID must be set in .env file")
        return 1

    print(f"Connecting to Airtable Base ID: {AIRTABLE_BASE_ID}, Table: {AIRTABLE_TABLE_NAME}")
    try:
        api = Api(AIRTABLE_API_KEY)
        base = api.base(AIRTABLE_BASE_ID)
        table = base.table(AIRTABLE_TABLE_NAME)
        print("Fetching records...")
        # First, try to get the fields to check if Local image exists
        try:
            fields = [IMAGE_URL_FIELD, CREDITS_FIELD, CREDITS_URL_FIELD, LOCAL_IMAGE_FIELD, "Name", "Image rotation", CROP_FIELD]
            records = table.all(fields=fields, max_records=1)
            
            # Debug: Print available fields from first record
            if records:
                print("\nAvailable fields in first record:")
                for field in records[0].get('fields', {}).keys():
                    print(f"  - {field}")
        except Exception as e:
            if 'UNKNOWN_FIELD_NAME' in str(e):
                print(f"Note: a required field is missing from Airtable. Expected: {', '.join(fields)}")
                print(f"Airtable said: {e}")
                return 1
            else:
                raise e

        # Fetch records based on the selected mode and whether we're in credits-only mode
        if args.only:
            # Targeted mode: just the named records, so a single re-crop doesn't
            # re-download the whole table
            names = ", ".join(f"{{Name}} = '{escape_formula_string(name)}'" for name in args.only)
            records = table.all(
                fields=fields,
                formula=f"AND({{Image URL}} != '', OR({names}))"
            )
            print(f"Found {len(records)} of {len(args.only)} named record(s) with an image URL.")
            found_names = {r.get('fields', {}).get('Name') for r in records}
            manual_slugs = find_manual_images().keys()
            for missing in [n for n in args.only if n not in found_names and slugify(n) not in manual_slugs]:
                print(f"  Warning: no record named '{missing}' with an image URL.")
        elif args.cropped:
            records = table.all(
                fields=fields,
                formula=f"AND({{Image URL}} != '', {{{CROP_FIELD}}} != '')"
            )
            print(f"Found {len(records)} records with a crop value.")
        elif args.credits_only:
            if args.new:
                # In credits-only mode, fetch records that have no credits
                records = table.all(
                    fields=fields,
                    formula=f"AND({{Image URL}} != '', {{Image credits}} = '')"
                )
                print(f"Found {len(records)} records without credits.")
            else:  # args.all
                # In credits-only mode, fetch all records with image URLs
                records = table.all(
                    fields=fields,
                    formula=f"{{Image URL}} != ''"
                )
                print(f"Found {len(records)} records with image URLs.")
        else:
            if args.new:
                # Normal mode: fetch records without local images
                records = table.all(
                    fields=fields,
                    formula=f"AND({{Image URL}} != '', {{Local image}} = '')"
                )
                print(f"Found {len(records)} records without local images.")
            else:  # args.all
                # Normal mode: fetch all records with image URLs
                records = table.all(
                    fields=fields,
                    formula=f"{{Image URL}} != ''"
                )
                print(f"Found {len(records)} records with image URLs.")

    except Exception as e:
        print(f"Error connecting to or fetching from Airtable: {e}")
        return 1

    manual_sources = find_manual_images()

    updates = []
    processed_count = 0
    updated_count = 0
    skipped_count = 0
    error_count = 0
    image_errors = []  # Track image processing errors
    credits_errors = []  # Track image link/credits errors
    missing_credits = []  # Images from other sites whose credits need filling in by hand

    for record in records:
        processed_count += 1
        record_id = record['id']
        image_url = record.get('fields', {}).get(IMAGE_URL_FIELD)
        title = record.get('fields', {}).get('Name', '')
        current_local = record.get('fields', {}).get(LOCAL_IMAGE_FIELD)
        current_credits = record.get('fields', {}).get(CREDITS_FIELD)
        current_crop = record.get('fields', {}).get(CROP_FIELD)

        print(f"\nProcessing record {processed_count}/{len(records)}: {record_id}")
        print(f"  Title: {title}")
        print(f"  Image URL: {image_url}")
        print(f"  {CROP_FIELD}: {current_crop if current_crop else '(none set)'}")
        if current_local:
            print(f"  Current local image: {current_local}")
        if current_credits:
            print(f"  Current credits: {current_credits}")

        # Any site is fine, as long as it's a web URL
        image_url = (image_url or '').strip()
        if not image_url.lower().startswith(('http://', 'https://')):
            print("  Skipping: No valid image URL found (must start with http:// or https://).")
            skipped_count += 1
            continue

        # Skip if no title
        if not title:
            print("  Skipping: No title found for the record.")
            skipped_count += 1
            continue

        # A manual original wins over the URL, so downloading must not overwrite it
        if slugify(title) in manual_sources:
            print(f"  Skipping: uses manual image {os.path.basename(manual_sources[slugify(title)])}.")
            skipped_count += 1
            continue

        credits_data = None
        if has_automatic_credits(image_url):
            filename = extract_filename_from_url(image_url)
            if not filename:
                print("  Skipping: Could not extract filename from URL.")
                skipped_count += 1
                continue

            print(f"  Extracted filename: {filename}")
            credits_data = get_image_credits(filename, image_url)
            if not credits_data:
                credits_errors.append({"title": title, "record_id": record_id, "filename": filename})
        else:
            # We can't look up credits for other sites, so whatever is in Airtable stays
            if current_credits:
                print("  Credits: keeping the existing ones (no automatic credits for this site).")
            else:
                print("  Credits: none set, fill them in by hand (no automatic credits for this site).")
                missing_credits.append({"title": title, "record_id": record_id, "url": image_url})
            if args.credits_only:
                skipped_count += 1
                continue

        # Only download and optimize image if not in credits-only mode
        local_image_path = None
        if not args.credits_only:
            rotation = record.get('fields', {}).get('Image rotation', 0)
            crop = parse_crop(current_crop)
            local_image_path = download_and_optimize_image(image_url, title, rotation, crop)
            if not local_image_path:
                image_errors.append({"title": title, "record_id": record_id, "url": image_url})

        if credits_data or local_image_path:
            update_payload = {}
            needs_update = False

            if credits_data:
                if credits_data.get("credits"):
                    update_payload[CREDITS_FIELD] = credits_data["credits"]
                    needs_update = True
                    print(f"    -> Credits: {credits_data['credits']}")
                if credits_data.get("url"):
                    update_payload[CREDITS_URL_FIELD] = credits_data["url"]
                    needs_update = True
                    print(f"    -> Credits URL: {credits_data['url']}")

            if local_image_path and LOCAL_IMAGE_FIELD in fields:
                # Always update the local image path when reprocessing existing images
                # This ensures we get the latest image even if the path is the same
                if args.all or args.cropped or args.only:
                    update_payload[LOCAL_IMAGE_FIELD] = local_image_path
                    needs_update = True
                    print(f"    -> Local image: {local_image_path}")
                else:
                    # In --new mode, only update if there's no current local image
                    if not current_local:
                        update_payload[LOCAL_IMAGE_FIELD] = local_image_path
                        needs_update = True
                        print(f"    -> Local image: {local_image_path}")

            if needs_update:
                updates.append({
                    "id": record_id,
                    "fields": update_payload
                })
                updated_count += 1
                print("  Added to batch update.")
            else:
                print("  Skipping update: No new info found.")
                skipped_count += 1
        else:
            error_count += 1
            print("  Skipping: Error fetching or processing data.")

        time.sleep(REQUEST_DELAY)

        # Send batch updates every 10 records
        if len(updates) >= 10:
            print("\n--- Sending batch update ---")
            try:
                # pyairtable batch_update expects a list of dicts with 'id' and 'fields'
                table.batch_update(updates)
                print(f"--- Batch update successful ({len(updates)} records) ---")
                updates = []
            except Exception as e:
                print(f"--- Batch update failed: {e} ---")
                error_count += len(updates)
                updates = []

    # Send any remaining updates
    if updates:
        print("\n--- Sending final batch update ---")
        try:
            table.batch_update(updates)
            print(f"--- Final batch update successful ({len(updates)} records) ---")
        except Exception as e:
            print(f"--- Final batch update failed: {e} ---")
            error_count += len(updates)

    try:
        manual_updated, manual_errors = process_manual_images(table, args, manual_sources)
        updated_count += manual_updated
        image_errors.extend(manual_errors)
    except Exception as e:
        print(f"--- Manual images failed: {e} ---")
        error_count += 1

    print("\n--- Script Finished ---")
    print(f"Total Records Processed: {processed_count}")
    print(f"Records Updated: {updated_count}")
    print(f"Records Skipped: {skipped_count}")
    print(f"Errors: {error_count}")
    
    # Not an error, just a reminder
    if missing_credits:
        print(f"\nImage credits to fill in by hand ({len(missing_credits)}):")
        for item in missing_credits:
            print(f"  - {item['title']} (ID: {item['record_id']})")
            print(f"    URL: {item['url']}")

    # Report image and credits errors
    if image_errors or credits_errors:
        print("\n--- ERROR SUMMARY ---")
        if image_errors:
            print(f"\n⚠️  Image Processing Errors ({len(image_errors)}):")
            for err in image_errors:
                print(f"  - {err['title']} (ID: {err['record_id']})")
                print(f"    URL: {err['url']}")
        if credits_errors:
            print(f"\n⚠️  Image Link/Credits Errors ({len(credits_errors)}):")
            for err in credits_errors:
                print(f"  - {err['title']} (ID: {err['record_id']})")
                print(f"    Filename: {err['filename']}")
        print("")
    
    # Exit with error code if there were any errors
    if image_errors or credits_errors or error_count > 0:
        return 1
    return 0

if __name__ == "__main__":
    exit_code = main()
    exit(exit_code if exit_code is not None else 0)