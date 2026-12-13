"""Platform-aware Chrome startup, without touching existing browser sessions."""
import os
import pathlib
import platform
import re
import shutil
import subprocess


def create_browser(state):
    import undetected_chromedriver as uc
    from selenium.webdriver.common.selenium_manager import SeleniumManager

    os.environ.setdefault('SE_AVOID_STATS', 'true')
    paths = SeleniumManager().binary_paths(['--browser', 'chrome'])
    browser = paths['browser_path']
    version = subprocess.check_output([browser, '--version'], text=True, timeout=10)
    major = int(re.search(r'\b(\d+)\.', version).group(1))
    # UC's downloader chooses an Intel binary on Apple Silicon. Let Selenium
    # select architecture/version, then patch a private copy of that driver.
    directory = pathlib.Path(state) / '.cache' / 'chromedriver'
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    driver = directory / pathlib.Path(paths['driver_path']).name
    shutil.copy2(paths['driver_path'], driver)
    driver.chmod(0o700)
    uc.Patcher(executable_path=str(driver), version_main=major).auto()
    if platform.system() == 'Darwin':
        # Patching invalidates the downloaded binary's signature. Apple Silicon
        # requires an ad-hoc signature for our modified local executable.
        subprocess.run(['codesign', '--force', '--sign', '-', str(driver)],
                       check=True, capture_output=True, timeout=15)

    class SandboxedOptions(uc.ChromeOptions):
        def add_argument(self, argument):
            # UC adds this unconditionally, even with no_sandbox=False.
            if argument != '--no-sandbox':
                super().add_argument(argument)

    return uc.Chrome(
        options=SandboxedOptions(),
        browser_executable_path=browser,
        driver_executable_path=str(driver),
        version_main=major,
        no_sandbox=False,
    )
