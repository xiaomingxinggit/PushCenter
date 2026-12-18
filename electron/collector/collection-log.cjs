function watchPage(page, role, log, isClosing) {
    if (!log || !page?.on) return;
    const closed = () => log('page_closed', { page: role, closing: isClosing() });
    const crashed = () => log('page_crashed', { page: role, closing: isClosing() });
    page.on('close', closed);
    page.on('crash', crashed);
    return () => {
        page.off('close', closed);
        page.off('crash', crashed);
    };
}

module.exports = { watchPage };
