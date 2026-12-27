import { NameAllocator } from '@/src/backend/names.ts';

const keywords = `auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Alignas _Alignof _Atomic _Bool _Complex _Generic _Imaginary _Noreturn _Static_assert _Thread_local bool true false NULL`;
// Identifiers declared by the headers the generated code includes. Taking one
// would redeclare a library function or macro, so source names never use them.
const library = `
abort abs atexit atof atoi atol bsearch calloc div exit free getenv labs malloc qsort rand realloc srand strtod strtol strtoul system
size_t ptrdiff_t uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t intptr_t uintptr_t
FILE EOF stdin stdout stderr fclose fflush fgetc fgets fopen fprintf fputc fputs fread fscanf fwrite getc getchar printf putc putchar puts scanf snprintf sprintf
memchr memcmp memcpy memmove memset strcat strchr strcmp strcpy strlen strncmp strncpy strrchr strstr
acos asin atan atan2 cbrt ceil copysign cos cosh exp exp2 expm1 fabs floor fma fmax fmin fmod frexp hypot ldexp lgamma log log10 log1p log2 lrint lround modf nan nearbyint pow remainder rint round scalbn signbit sin sinh sqrt tan tanh tgamma trunc isfinite isinf isnan isnormal fpclassify HUGE_VAL INFINITY NAN
index rindex bcmp bcopy bzero ffs ffsl ffsll fls flsl strcasecmp strncasecmp strdup strndup strnlen stpcpy stpncpy strtok strtok_r strspn strcspn strpbrk strcoll strxfrm strerror strerror_r strsep strsignal strlcpy strlcat memccpy memmem
atoll llabs ldiv lldiv strtoll strtoull strtof strtold mblen mbtowc wctomb mbstowcs wcstombs _Exit quick_exit at_quick_exit aligned_alloc alloca rand_r random srandom drand48 erand48 lrand48 mrand48 srand48 setenv unsetenv putenv mkstemp mkdtemp realpath posix_memalign arc4random reallocarray qsort_r
remove rename tmpfile tmpnam setbuf setvbuf ungetc vprintf vfprintf vsnprintf vsprintf vscanf vfscanf vsscanf sscanf perror fseek ftell rewind fgetpos fsetpos feof ferror clearerr popen pclose fileno getline getdelim dprintf asprintf vasprintf fdopen freopen flockfile ftrylockfile funlockfile
j0 j1 jn y0 y1 yn gamma drem finite scalb significand erf erfc acosh asinh atanh ilogb logb nextafter nexttoward remquo roundeven fdim exp10 sincos signgam isgreater isgreaterequal isless islessequal islessgreater isunordered
`;
// The C runtime's own symbols and the hidden parameter names of generated bodies.
const runtime = `main live_contexts allocate_context release_context retain_context unique_context reuse_context print_number print_string print_int print_char utf8_encode utf8_decode char_of_int int_add int_sub int_mul int_div int_rem int_of_float float_round float_floor float_ceil float_trunc encode String string_builder environment opaque ctx replacement focus write result value cell handle`;
const generated =
    /^(?:L\d+|A\d+|fn\d+|v\d+|i\d+|arg\d+|back\d+|read\d+|write\d+|value\d+|result\d+|native\d+|dispose\d+|focus[A-Za-z_0-9]*|restore[A-Za-z_0-9]*|Restore\d+|LensResult[A-Za-z_0-9]*|Backing_[A-Za-z_0-9]*|result_adapter\d+|(?:drop|dup|share|print|char_list|round|host_print|host_write|host_key|host_random|host_input|vector_[a-z]+)_[A-Za-z_0-9]+|(?:laminar|string|builder)_[A-Za-z_0-9]*)$/;

/** Names a source definition must avoid only when the program calls the import that needs them. */
export const importReserved: Record<string, readonly string[]> = {
    waitKey: ['poll', 'pollfd', 'read', 'isatty', 'tcgetattr', 'tcsetattr', 'termios'],
    random: ['time', 'strtoul'],
};

export const cNameRules = {
    reserved: [keywords, library, runtime].flatMap((s) => s.split(/\s+/).filter(Boolean)),
    generated,
};

/** C's ordinary-identifier namespace: functions, typedefs and file-scope objects. */
export class CNames extends NameAllocator {
    /** `generated` is what more of the generated names look like. */
    constructor(reserved: Iterable<string> = [], generated?: RegExp) {
        super(
            generated
                ? {
                      ...cNameRules,
                      generated: RegExp(`${cNameRules.generated.source}|${generated.source}`),
                  }
                : cNameRules,
            reserved,
        );
    }
}

export const cScalars = {
    char: 'uint32_t',
    i64: 'int64_t',
    f64: 'double',
    u8: 'uint8_t',
    u32: 'uint32_t',
    u64: 'uint64_t',
    bool: 'bool',
    string: 'String',
};
